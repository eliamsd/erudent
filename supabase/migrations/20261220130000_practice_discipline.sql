-- Practice per discipline
--
--   next_practice_question(tier,min,max,discipline)   player   Serves only that discipline's practice questions.
--   submit_practice_answer(answer, discipline)         player   Answers the question served in that discipline.
--   skip_practice_question(discipline)                 player   Skips the question served in that discipline.
--   practice_stats(discipline)                         signed in   Stats for that discipline only.
--   get_mastery(user, discipline default 'math')       anyone   Mastery rows for that discipline only.
--
-- The old signatures stay and act on math, so existing callers keep working.
-- Disabled (inactive) disciplines raise 'discipline_disabled'; null, blank or unknown ones raise
-- 'invalid_discipline'. Both are checked before anything is written. practice_stats allows an
-- inactive discipline since it's read-only.
--
-- Each player has one practice_state row per discipline (level, tier, streak, served question),
-- and every attempt records its question's discipline, so progress never leaks across.
--
-- New overloads take the discipline as a required trailing arg with no defaults: with defaults on
-- both, a 3-arg call to next_practice_question would be ambiguous.

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------

alter table public.practice_state
  add column if not exists discipline text not null default 'math' references public.disciplines(id);

alter table public.practice_state drop constraint if exists practice_state_pkey;
alter table public.practice_state add constraint practice_state_pkey primary key (user_id, discipline);

alter table public.practice_attempts
  add column if not exists discipline text references public.disciplines(id);

update public.practice_attempts a
   set discipline = q.discipline
  from public.questions q
 where q.id = a.question_id and a.discipline is null;

update public.practice_attempts set discipline = 'math' where discipline is null;

alter table public.practice_attempts
  alter column discipline set default 'math',
  alter column discipline set not null;

create index if not exists practice_attempts_user_discipline_idx
  on public.practice_attempts (user_id, discipline);

-- ---------------------------------------------------------------------
-- Gate
-- ---------------------------------------------------------------------

-- The discipline id if it exists and is active. Raises before any write.
create or replace function private.practice_discipline(p_discipline text)
returns text language plpgsql stable security definer set search_path = public, private, pg_temp as $$
declare v_active boolean;
begin
  if p_discipline is null or btrim(p_discipline) = '' then raise exception 'invalid_discipline'; end if;
  select d.active into v_active from disciplines d where d.id = p_discipline;
  if not found then raise exception 'invalid_discipline'; end if;
  if not v_active then raise exception 'discipline_disabled'; end if;
  return p_discipline;
end
$$;

revoke all on function private.practice_discipline(text) from public, anon, authenticated;
grant execute on function private.practice_discipline(text) to service_role;

-- ---------------------------------------------------------------------
-- Picker
-- ---------------------------------------------------------------------

-- Same order as pick_practice_question (never seen first, then practiced longest ago), one discipline.
create or replace function private.pick_practice_question_for(p_uid uuid, p_tier int, p_discipline text)
returns uuid language sql security definer set search_path = public, private, pg_temp as $$
  select q.id
    from public.questions q
    left join lateral (
      select max(a.created_at) as last_at
        from public.practice_attempts a
       where a.user_id = p_uid and a.question_id = q.id) pa on true
   where q.active and q.pool = 'practice' and q.discipline = p_discipline and q.tier = p_tier
   order by (pa.last_at is not null
             or exists (select 1 from public.seen_questions s where s.user_id = p_uid and s.question_id = q.id)),
            pa.last_at nulls first,
            random()
   limit 1;
$$;

create or replace function private.pick_practice_question(p_uid uuid, p_tier int)
returns uuid language sql security definer set search_path = public, private, pg_temp as $$
  select private.pick_practice_question_for(p_uid, p_tier, 'math');
$$;

revoke all on function
  private.pick_practice_question_for(uuid, int, text),
  private.pick_practice_question(uuid, int)
from public, anon, authenticated;
grant execute on function
  private.pick_practice_question_for(uuid, int, text),
  private.pick_practice_question(uuid, int)
to service_role;

-- ---------------------------------------------------------------------
-- Recording an attempt: the attempt takes the served question's discipline.
-- ---------------------------------------------------------------------

create or replace function private.record_practice(p_state public.practice_state, p_q public.questions, p_answer text)
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  v_ok boolean := p_answer is not null and p_answer = p_q.answer;
  v_streak int := case when v_ok then p_state.streak + 1 else 0 end;
  v_tier int := p_state.current_tier;
  v_level numeric := p_state.level;
begin
  if p_state.auto_tier then
    v_level := private.practice_next_level(p_state.level, p_q.tier, v_ok, p_state.min_tier, p_state.max_tier);
    v_tier := private.practice_tier_for(v_level, p_state.current_tier, p_state.min_tier, p_state.max_tier);
  end if;

  insert into practice_attempts (user_id, question_id, tier, answer, correct, discipline)
  values (p_state.user_id, p_q.id, p_q.tier, p_answer, v_ok, p_q.discipline);

  insert into seen_questions (user_id, question_id) values (p_state.user_id, p_q.id)
  on conflict do nothing;

  update practice_state
     set current_question_id = null, served_at = null,
         streak = v_streak, best_streak = greatest(best_streak, v_streak),
         current_tier = v_tier, level = v_level
   where user_id = p_state.user_id and discipline = p_state.discipline;

  return jsonb_build_object(
    'status', 'ok', 'correct', v_ok, 'answer', p_q.answer, 'solution', p_q.solution,
    'streak', v_streak, 'tier', v_tier,
    'progress', case when p_state.auto_tier then private.practice_progress(v_level, v_tier) end);
end
$$;

-- ---------------------------------------------------------------------
-- Next question
-- ---------------------------------------------------------------------

-- The 20261117120000 body, per discipline.
create or replace function private.next_practice_question_base(p_tier int, p_min int, p_max int, p_discipline text)
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.practice_player();
  v_disc text;
  st public.practice_state;
  q public.questions;
  v_qid uuid;
  v_elo_tier int;
  v_min int;
  v_max int;
  v_level numeric;
begin
  if p_tier is not null and p_tier not between 1 and 6 then raise exception 'invalid_tier'; end if;
  if (p_min is not null and p_min not between 1 and 6) or (p_max is not null and p_max not between 1 and 6) then
    raise exception 'invalid_tier';
  end if;
  v_disc := private.practice_discipline(p_discipline);
  select public.tier_for_elo(elo) into v_elo_tier from profiles where id = uid;

  insert into practice_state (user_id, discipline, current_tier, auto_tier, level)
  values (uid, v_disc, coalesce(p_tier, v_elo_tier), p_tier is null, v_elo_tier + 0.25)
  on conflict (user_id, discipline) do nothing;
  select * into st from practice_state where user_id = uid and discipline = v_disc for update;

  if p_tier is not null then
    if st.auto_tier or st.current_tier <> p_tier then
      update practice_state set auto_tier = false, current_tier = p_tier
       where user_id = uid and discipline = v_disc returning * into st;
    end if;
  else
    v_min := coalesce(p_min, st.min_tier);
    v_max := coalesce(p_max, st.max_tier);
    if v_min > v_max then raise exception 'invalid_range'; end if;
    if not st.auto_tier or v_min <> st.min_tier or v_max <> st.max_tier then
      -- Level stays where your answers put it, just pulled inside the range.
      v_level := least(v_max + 0.99, greatest(v_min::numeric, st.level));
      update practice_state
         set auto_tier = true, min_tier = v_min, max_tier = v_max, level = v_level,
             current_tier = least(v_max, greatest(v_min, floor(v_level)::int))
       where user_id = uid and discipline = v_disc returning * into st;
    end if;
  end if;

  if st.current_question_id is not null then
    select * into q from questions where id = st.current_question_id and active;
  end if;
  if q.id is null then
    -- Into a variable first: the picker is random, so inline in a WHERE it would run once per row.
    v_qid := private.pick_practice_question_for(uid, st.current_tier, v_disc);
    if v_qid is null then raise exception 'no_questions_for_tier %', st.current_tier; end if;
    select * into q from questions where id = v_qid;
    update practice_state set current_question_id = q.id, served_at = now()
     where user_id = uid and discipline = v_disc;
  end if;

  -- Never the answer or solution.
  return jsonb_build_object(
    'question_id', q.id, 'tier', q.tier, 'topic', q.topic, 'prompt', q.prompt,
    'auto', st.auto_tier, 'selected_tier', st.current_tier,
    'min_tier', st.min_tier, 'max_tier', st.max_tier,
    'progress', case when st.auto_tier then private.practice_progress(st.level, st.current_tier) end);
end
$$;

create or replace function private.next_practice_question_base(p_tier int default null, p_min int default null, p_max int default null)
returns jsonb language sql security definer set search_path = public, private, pg_temp as $$
  select private.next_practice_question_base(p_tier, p_min, p_max, 'math'::text);
$$;

revoke all on function
  private.next_practice_question_base(int, int, int, text),
  private.next_practice_question_base(int, int, int)
from public, anon, authenticated;
grant execute on function
  private.next_practice_question_base(int, int, int, text),
  private.next_practice_question_base(int, int, int)
to service_role;

-- Same choices wrapper as 20261220120000_mc_choices_safe, per discipline.
create or replace function public.next_practice_question(p_tier int, p_min int, p_max int, p_discipline text)
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  v jsonb;
  v_choices jsonb;
begin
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

create or replace function public.next_practice_question(p_tier int default null, p_min int default null, p_max int default null)
returns jsonb language sql security definer set search_path = public, private, pg_temp as $$
  select public.next_practice_question(p_tier, p_min, p_max, 'math'::text);
$$;

revoke all on function
  public.next_practice_question(int, int, int, text),
  public.next_practice_question(int, int, int)
from public, anon, authenticated;
grant execute on function
  public.next_practice_question(int, int, int, text),
  public.next_practice_question(int, int, int)
to authenticated, service_role;

-- ---------------------------------------------------------------------
-- Submit and skip
-- ---------------------------------------------------------------------

-- Wrong format doesn't use up the question.
create or replace function public.submit_practice_answer(p_answer text, p_discipline text)
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.practice_player();
  v_disc text := private.practice_discipline(p_discipline);
  st public.practice_state;
  q public.questions;
  v_norm text;
begin
  select * into st from practice_state where user_id = uid and discipline = v_disc for update;
  if st.current_question_id is null then return jsonb_build_object('status', 'no_question'); end if;
  select * into q from questions where id = st.current_question_id;
  v_norm := private.normalize_for_question(q.choices, p_answer);
  if v_norm is null then return jsonb_build_object('status', 'invalid_format'); end if;
  return private.record_practice(st, q, v_norm);
end
$$;

create or replace function public.submit_practice_answer(p_answer text)
returns jsonb language sql security definer set search_path = public, private, pg_temp as $$
  select public.submit_practice_answer(p_answer, 'math'::text);
$$;

-- Counts as wrong (streak and auto tier), and shows the answer.
create or replace function public.skip_practice_question(p_discipline text)
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.practice_player();
  v_disc text := private.practice_discipline(p_discipline);
  st public.practice_state;
  q public.questions;
begin
  select * into st from practice_state where user_id = uid and discipline = v_disc for update;
  if st.current_question_id is null then return jsonb_build_object('status', 'no_question'); end if;
  select * into q from questions where id = st.current_question_id;
  return private.record_practice(st, q, null);
end
$$;

create or replace function public.skip_practice_question()
returns jsonb language sql security definer set search_path = public, private, pg_temp as $$
  select public.skip_practice_question('math'::text);
$$;

-- ---------------------------------------------------------------------
-- Stats (read-only, so an inactive discipline is allowed)
-- ---------------------------------------------------------------------

create or replace function public.practice_stats(p_discipline text)
returns jsonb language plpgsql stable security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.require_uid();
  st public.practice_state;
  v_attempted int;
  v_correct int;
  v_by_tier jsonb;
begin
  if p_discipline is null or btrim(p_discipline) = ''
     or not exists (select 1 from disciplines d where d.id = p_discipline) then
    raise exception 'invalid_discipline';
  end if;
  select * into st from practice_state where user_id = uid and discipline = p_discipline;
  select count(*), count(*) filter (where correct) into v_attempted, v_correct
    from practice_attempts where user_id = uid and discipline = p_discipline;
  select coalesce(jsonb_agg(jsonb_build_object('tier', tier, 'attempted', n, 'correct', c) order by tier), '[]')
    into v_by_tier
    from (select tier, count(*) as n, count(*) filter (where correct) as c
            from practice_attempts where user_id = uid and discipline = p_discipline group by tier) t;
  return jsonb_build_object(
    'attempted', v_attempted, 'correct', v_correct,
    'streak', coalesce(st.streak, 0), 'best_streak', coalesce(st.best_streak, 0),
    'auto', coalesce(st.auto_tier, true), 'tier', st.current_tier,
    'min_tier', coalesce(st.min_tier, 1), 'max_tier', coalesce(st.max_tier, 6),
    'by_tier', v_by_tier);
end
$$;

create or replace function public.practice_stats()
returns jsonb language sql stable security definer set search_path = public, private, pg_temp as $$
  select public.practice_stats('math'::text);
$$;

revoke all on function
  public.submit_practice_answer(text, text),
  public.submit_practice_answer(text),
  public.skip_practice_question(text),
  public.skip_practice_question(),
  public.practice_stats(text),
  public.practice_stats()
from public, anon, authenticated;
grant execute on function
  public.submit_practice_answer(text, text),
  public.submit_practice_answer(text),
  public.skip_practice_question(text),
  public.skip_practice_question(),
  public.practice_stats(text),
  public.practice_stats()
to authenticated, service_role;

-- ---------------------------------------------------------------------
-- Mastery per discipline (math by default)
-- ---------------------------------------------------------------------

drop function public.get_mastery(uuid);

create function public.get_mastery(p_user uuid default auth.uid(), p_discipline text default 'math')
returns table(topic text, tier int, attempted int, correct int)
language sql stable security definer set search_path = public, private, pg_temp as $$
  with answers as (
    select mq.question_id, s.correct
      from public.submissions s
      join public.matches m          on m.id = s.match_id
      join public.match_players mp   on mp.match_id = s.match_id and mp.user_id = s.user_id
      join public.match_questions mq on mq.match_id = s.match_id and mq.slot = s.slot
     where s.user_id = p_user
       and not mp.is_ghost
       and m.status = 'finished'
       and m.mode in ('ranked', 'async')
    union all
    select a.question_id, a.correct
      from public.practice_attempts a
     where a.user_id = p_user
  )
  select q.topic, q.tier, count(*)::int, (count(*) filter (where a.correct))::int
    from answers a
    join public.questions q on q.id = a.question_id
   where q.discipline = p_discipline
   group by q.topic, q.tier
   order by q.topic, q.tier;
$$;

revoke execute on function public.get_mastery(uuid, text) from public;
grant execute on function public.get_mastery(uuid, text) to anon, authenticated, service_role;
