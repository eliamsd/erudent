-- Guest matches: a 3-question practice run for visitors without an account.
--
--   public.guest_start(ip_hash, session_hash)                 anon  new match, 3 prompts (no answers)
--   public.guest_answer(match, session_hash, idx, answer)     anon  grade one slot on the server
--   public.guest_finish(match, session_hash)                  anon  score + comparison with past runs
--
-- Questions come only from the active math practice pool; nothing ranked is read or written
-- (no profiles, Elo, matches, submissions, practice_attempts or seen_questions).
-- Rate limit: 10 guest_start per ip_hash per hour, serialized with an advisory lock per ip_hash.
-- Matches and rate hits are purged after 24h (hourly cron + on every guest_start).
-- guest_recorded_runs keeps only score and total time, never a hash.
-- Tables have RLS on and no policies: clients only reach them through the RPCs.

create table public.guest_matches (
  id uuid primary key default gen_random_uuid(),
  session_hash text not null,
  question_ids uuid[] not null check (array_length(question_ids, 1) = 3),
  started_at timestamptz not null default now(),
  answers text[] not null default '{NULL,NULL,NULL}',
  correct boolean[] not null default '{NULL,NULL,NULL}',
  ms int[] not null default '{NULL,NULL,NULL}',
  finished_at timestamptz
);
create index guest_matches_started_at_idx on public.guest_matches (started_at);

create table public.guest_rate_hits (
  id bigint generated always as identity primary key,
  ip_hash text not null,
  session_hash text not null,
  created_at timestamptz not null default now()
);
create index guest_rate_hits_ip_created_idx on public.guest_rate_hits (ip_hash, created_at);

create table public.guest_recorded_runs (
  id bigint generated always as identity primary key,
  score int not null,
  total_ms int not null,
  created_at timestamptz not null default now()
);

alter table public.guest_matches enable row level security;
alter table public.guest_rate_hits enable row level security;
alter table public.guest_recorded_runs enable row level security;

revoke all on table public.guest_matches, public.guest_rate_hits, public.guest_recorded_runs
  from public, anon, authenticated;
grant all on table public.guest_matches, public.guest_rate_hits, public.guest_recorded_runs to service_role;

create function private.guest_pick_questions()
returns uuid[] language plpgsql security definer set search_path = public, private, pg_temp as $$
declare v_ids uuid[];
begin
  select array_agg(id) into v_ids
    from (select id from questions
           where active and pool = 'practice' and discipline = 'math'
           order by random() limit 3) s;
  if coalesce(array_length(v_ids, 1), 0) < 3 then
    raise exception 'no_questions';
  end if;
  return v_ids;
end
$$;

revoke all on function private.guest_pick_questions() from public, anon, authenticated;

create function private.purge_guest()
returns void language plpgsql security definer set search_path = public, private, pg_temp as $$
begin
  delete from guest_matches where started_at < now() - interval '24 hours';
  delete from guest_rate_hits where created_at < now() - interval '24 hours';
end
$$;

revoke all on function private.purge_guest() from public, anon, authenticated;
grant execute on function private.purge_guest() to service_role;

create function public.guest_start(p_ip_hash text, p_session_hash text)
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  v_ids uuid[];
  v_mid uuid;
  v_n int;
  v_questions jsonb;
begin
  if p_ip_hash is null or p_ip_hash = '' or p_session_hash is null or p_session_hash = '' then
    raise exception 'invalid_session';
  end if;

  perform private.purge_guest();
  perform pg_advisory_xact_lock(hashtext('guest_start:' || p_ip_hash));

  select count(*) into v_n from guest_rate_hits
   where ip_hash = p_ip_hash and created_at > now() - interval '1 hour';
  if v_n >= 10 then
    raise exception 'rate_limited';
  end if;

  v_ids := private.guest_pick_questions();

  insert into guest_rate_hits (ip_hash, session_hash) values (p_ip_hash, p_session_hash);
  insert into guest_matches (session_hash, question_ids) values (p_session_hash, v_ids)
  returning id into v_mid;

  select jsonb_agg(jsonb_build_object('idx', t.ord - 1, 'prompt', q.prompt, 'choices', q.choices) order by t.ord)
    into v_questions
    from unnest(v_ids) with ordinality as t(qid, ord)
    join questions q on q.id = t.qid;

  return jsonb_build_object('match_id', v_mid, 'questions', v_questions);
end
$$;

create function public.guest_answer(p_match uuid, p_session_hash text, p_idx int, p_answer text)
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  g guest_matches;
  q questions;
  v_norm text;
  v_ok boolean;
  v_ms int;
begin
  select * into g from guest_matches
   where id = p_match and session_hash = p_session_hash
   for update;
  if not found then raise exception 'not_found'; end if;
  if g.finished_at is not null then raise exception 'match_finished'; end if;
  if p_idx is null or p_idx < 0 or p_idx > 2 then raise exception 'invalid_idx'; end if;
  if g.answers[p_idx + 1] is not null then raise exception 'already_answered'; end if;

  select * into q from questions where id = g.question_ids[p_idx + 1];
  if not found then raise exception 'not_found'; end if;

  v_norm := private.normalize_for_question(q.choices, p_answer);
  if v_norm is null then return jsonb_build_object('status', 'invalid_format'); end if;

  v_ok := v_norm = q.answer;
  v_ms := floor(extract(epoch from (now() - g.started_at)) * 1000);
  update guest_matches
     set answers[p_idx + 1] = v_norm,
         correct[p_idx + 1] = v_ok,
         ms[p_idx + 1] = v_ms
   where id = g.id;

  return jsonb_build_object('status', 'ok', 'correct', v_ok, 'answer', q.answer);
end
$$;

create function public.guest_finish(p_match uuid, p_session_hash text)
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  g guest_matches;
  v_score int;
  v_total int;
  v_compared int;
  v_beaten int;
begin
  select * into g from guest_matches
   where id = p_match and session_hash = p_session_hash
   for update;
  if not found then raise exception 'not_found'; end if;

  select count(*) into v_score from unnest(g.correct) c where c is true;

  if g.finished_at is null then
    g.finished_at := now();
    update guest_matches set finished_at = g.finished_at where id = g.id;
    v_total := floor(extract(epoch from (g.finished_at - g.started_at)) * 1000);
    select count(*), count(*) filter (where score < v_score or (score = v_score and total_ms > v_total))
      into v_compared, v_beaten
      from guest_recorded_runs;
    insert into guest_recorded_runs (score, total_ms) values (v_score, v_total);
  else
    -- Already finished: its own run was recorded at finished_at, so compare only with earlier runs.
    v_total := floor(extract(epoch from (g.finished_at - g.started_at)) * 1000);
    select count(*), count(*) filter (where score < v_score or (score = v_score and total_ms > v_total))
      into v_compared, v_beaten
      from guest_recorded_runs
     where created_at < g.finished_at;
  end if;

  return jsonb_build_object(
    'score', v_score,
    'total_ms', v_total,
    'compared_to', v_compared,
    'beat_pct', case when v_compared = 0 then null else round(100.0 * v_beaten / v_compared)::int end
  );
end
$$;

revoke all on function public.guest_start(text, text) from public;
revoke all on function public.guest_answer(uuid, text, int, text) from public;
revoke all on function public.guest_finish(uuid, text) from public;
grant execute on function public.guest_start(text, text) to anon, authenticated, service_role;
grant execute on function public.guest_answer(uuid, text, int, text) to anon, authenticated, service_role;
grant execute on function public.guest_finish(uuid, text) to anon, authenticated, service_role;

-- Supabase: pg_cron lives in pg_catalog, jobs in cron.job. Re-scheduling a name replaces the job.
create extension if not exists pg_cron with schema pg_catalog;
select cron.schedule('purge-guest-data', '0 * * * *', 'select private.purge_guest()');
