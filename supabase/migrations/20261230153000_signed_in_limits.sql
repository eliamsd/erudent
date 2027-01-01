-- Per-user rate limits on signed-in RPCs
--
-- Generous limits so a flood is refused with 'rate_limited' while normal play never hits them.
-- All use private.rate_limit(bucket, caller, max, window) from 20261105234143_early_access.
--
--   function                                          bucket            limit
--   public.next_practice_question(int,int,int,text)   practice_next     600 / 10 minutes
--   public.submit_practice_answer(text,text)          practice_submit   600 / 10 minutes
--   public.report_question(uuid,text,text)            report_question    30 / 1 hour
--   public.report_practice_question(uuid,text)        report_practice    30 / 1 hour
--   public.rename_username(text)                      rename_username    20 / 1 hour
--   public.update_profile_style(text,int,text)        profile_style      60 / 1 hour
--   public.log_event(text)                            log_event         120 / 10 minutes
--   public.sprint_start(uuid,text,jsonb,text,int)     sprint_start      120 / 1 hour  (keyed on p_user;
--                                                                                     keeps its 60/hour check)
--
-- Each body is the newest one verbatim plus one `perform private.rate_limit(...)` line. Reports,
-- renames and profile saves count only after validation and dedupe, so a rejected or duplicate
-- call uses no quota. Practice and log_event count every valid call. The (int,int,int) and
-- (text) practice overloads delegate to the ones changed here, so they are left alone.
-- Grants carry over with create or replace.
--
-- heartbeat, join_queue and submit_answer are deliberately unlimited: they sit on the hot path
-- of a live duel.

-- From 20261220130000_practice_discipline.
create or replace function public.next_practice_question(p_tier int, p_min int, p_max int, p_discipline text)
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  v jsonb;
  v_choices jsonb;
begin
  perform private.rate_limit('practice_next', private.require_uid()::text, 600, interval '10 minutes');
  -- Errors (invalid_tier, invalid_range, invalid_discipline, discipline_disabled, no_questions_for_tier)
  -- pass through unchanged.
  v := private.next_practice_question_base(p_tier, p_min, p_max, p_discipline);
  select q.choices into v_choices from questions q where q.id = (v ->> 'question_id')::uuid;
  if jsonb_typeof(v_choices) = 'array' and jsonb_array_length(v_choices) > 0 then
    v := v || jsonb_build_object('choices', v_choices);
  end if;
  return v;
end
$$;

-- From 20261220130000_practice_discipline.
create or replace function public.submit_practice_answer(p_answer text, p_discipline text)
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.practice_player();
  v_disc text := private.practice_discipline(p_discipline);
  st public.practice_state;
  q public.questions;
  v_norm text;
begin
  perform private.rate_limit('practice_submit', uid::text, 600, interval '10 minutes');
  select * into st from practice_state where user_id = uid and discipline = v_disc for update;
  if st.current_question_id is null then return jsonb_build_object('status', 'no_question'); end if;
  select * into q from questions where id = st.current_question_id;
  v_norm := private.normalize_for_question(q.choices, p_answer);
  if v_norm is null then return jsonb_build_object('status', 'invalid_format'); end if;
  return private.record_practice(st, q, v_norm);
end
$$;

-- From 20261123120000_dedupe_question_reports.
create or replace function public.report_question(p_match uuid, p_slot text, p_reason text)
returns void language plpgsql security definer set search_path = public, private, pg_temp as $$
declare uid uuid := private.require_uid(); v_qid uuid; v_reason text := left(coalesce(p_reason, ''), 500);
begin
  perform private.player_row(p_match, uid);
  select question_id into v_qid from match_questions where match_id = p_match and slot = p_slot;
  if v_qid is null then raise exception 'invalid_slot'; end if;
  perform pg_advisory_xact_lock(hashtext('report_question:' || uid || ':' || p_match || ':' || v_qid));
  if exists (
    select 1 from reports
     where reporter_id = uid and match_id = p_match and kind = 'question'
       and question_id = v_qid and reason = v_reason
  ) then
    return;
  end if;
  perform private.rate_limit('report_question', uid::text, 30, interval '1 hour');
  insert into reports (reporter_id, match_id, kind, question_id, reason)
  values (uid, p_match, 'question', v_qid, v_reason);
end
$$;

-- From 20261109120000_practice_mode.
create or replace function public.report_practice_question(p_question uuid, p_reason text)
returns void language plpgsql security definer set search_path = public, private, pg_temp as $$
declare uid uuid := private.require_uid();
begin
  if not exists (select 1 from practice_attempts where user_id = uid and question_id = p_question) then
    raise exception 'not_attempted';
  end if;
  if exists (select 1 from reports where reporter_id = uid and question_id = p_question
                                     and match_id is null and not resolved) then
    return;
  end if;
  perform private.rate_limit('report_practice', uid::text, 30, interval '1 hour');
  insert into reports (reporter_id, match_id, kind, question_id, reason)
  values (uid, null, 'question', p_question, left(coalesce(p_reason, ''), 500));
end
$$;

-- From 20261106025646_username_rules.
create or replace function public.rename_username(p_username text)
returns public.profiles language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.require_uid();
  u text := trim(p_username);
  problem text := private.username_problem(u);
  r public.profiles;
begin
  select * into r from profiles where id = uid for update;
  if not found then raise exception 'no_profile'; end if;
  if not exists (select 1 from private.username_flags where user_id = uid) then
    raise exception 'rename_not_needed';
  end if;
  if problem is not null then raise exception '%', problem; end if;
  if private.username_taken(u, uid) then raise exception 'username_taken'; end if;
  perform private.rate_limit('rename_username', uid::text, 20, interval '1 hour');
  update profiles set username = u where id = uid returning * into r;
  return r;
end
$$;

-- From 20261110120000_profile_style.
create or replace function public.update_profile_style(p_banner text, p_accent int, p_tagline text)
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.require_uid();
  t text := nullif(btrim(regexp_replace(coalesce(p_tagline, ''), '[[:space:][:cntrl:]]+', ' ', 'g')), '');
  r public.profiles;
begin
  if not exists (select 1 from profiles where id = uid) then raise exception 'no_profile'; end if;
  if p_banner is null or p_banner not in ('grid', 'mountain', 'construction', 'solid') then raise exception 'invalid_banner'; end if;
  if p_accent is null or p_accent not between 0 and 6 then raise exception 'invalid_accent'; end if;
  if char_length(t) > 60 then raise exception 'tagline_length'; end if;
  if private.tagline_blocked(t) then raise exception 'tagline_not_allowed'; end if;
  perform private.rate_limit('profile_style', uid::text, 60, interval '1 hour');

  update profiles set banner = p_banner, accent = p_accent, tagline = t where id = uid returning * into r;
  return jsonb_build_object('banner', r.banner, 'accent', r.accent, 'tagline', r.tagline);
end
$$;

-- From 20261228150000_launch_events.
create or replace function public.log_event(p_name text)
returns void
language plpgsql
security definer
set search_path = public, private, pg_temp
as $$
declare
  uid uuid;
begin
  uid := private.require_uid();
  if p_name is null or p_name not in ('signup', 'first_duel', 'first_sprint', 'visit') then
    raise exception 'unknown_event';
  end if;
  perform private.rate_limit('log_event', uid::text, 120, interval '10 minutes');
  insert into public.events (user_id, name) values (uid, p_name) on conflict do nothing;
end;
$$;

-- From 20261130170000_sprint_start_finish. Server only: p_user is trusted and is the caller key.
create or replace function public.sprint_start(p_user uuid, p_seed text, p_settings jsonb, p_preset text, p_duration_sec int)
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  v_id uuid;
  v_started_at timestamptz;
begin
  perform 1 from profiles where id = p_user for update;
  if not found then raise exception 'no_profile'; end if;

  if (select count(*) from sprint_runs
       where user_id = p_user and started_at > now() - interval '1 hour') >= 60 then
    raise exception 'rate_limited';
  end if;

  perform private.rate_limit('sprint_start', p_user::text, 120, interval '1 hour');

  update sprint_runs set status = 'expired', ended_at = now()
   where user_id = p_user and status = 'pending';

  insert into sprint_runs (user_id, seed, settings, preset, duration_sec)
  values (p_user, p_seed, p_settings, p_preset, p_duration_sec)
  returning id, started_at into v_id, v_started_at;

  return jsonb_build_object('id', v_id, 'started_at', v_started_at);
end
$$;
