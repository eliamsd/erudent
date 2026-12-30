-- Launch metrics over public.events, for the service role only.
-- Cohort = users with a signup event; all days are UTC calendar dates.
-- Shares and retention are fractions (0..1), null when the denominator is 0.

create or replace function public.launch_metrics()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with today as (
    select (now() at time zone 'utc')::date as d
  ),
  cohort as (
    select user_id, min((created_at at time zone 'utc')::date) as signup_day
    from public.events
    where name = 'signup'
    group by user_id
  ),
  totals as (
    select count(*)::int as n from cohort
  ),
  per_day as (
    select coalesce(
      jsonb_agg(jsonb_build_object('day', signup_day, 'count', n) order by signup_day),
      '[]'::jsonb
    ) as arr
    from (select signup_day, count(*)::int as n from cohort group by signup_day) s
  ),
  firsts as (
    select
      count(distinct c.user_id) filter (where e.name = 'first_duel') as duel,
      count(distinct c.user_id) filter (where e.name = 'first_sprint') as sprint
    from cohort c
    join public.events e on e.user_id = c.user_id
    where e.name in ('first_duel', 'first_sprint')
  ),
  retention as (
    select
      k.n,
      count(*) as eligible,
      count(*) filter (where exists (
        select 1 from public.events v
        where v.user_id = c.user_id
          and v.name = 'visit'
          and (v.created_at at time zone 'utc')::date = c.signup_day + k.n
      )) as hits
    from (values (1), (7), (30)) as k(n)
    join cohort c on c.signup_day <= (select d from today) - k.n
    group by k.n
  ),
  rates as (
    select
      max(hits::numeric / nullif(eligible, 0)) filter (where n = 1) as d1,
      max(hits::numeric / nullif(eligible, 0)) filter (where n = 7) as d7,
      max(hits::numeric / nullif(eligible, 0)) filter (where n = 30) as d30
    from retention
  )
  select jsonb_build_object(
    'total_signups', t.n,
    'signups_per_day', p.arr,
    'first_duel_share', f.duel::numeric / nullif(t.n, 0),
    'first_sprint_share', f.sprint::numeric / nullif(t.n, 0),
    'd1_retention', r.d1,
    'd7_retention', r.d7,
    'd30_retention', r.d30
  )
  from totals t, per_day p, firsts f, rates r;
$$;

revoke all on function public.launch_metrics() from public, anon, authenticated;
grant execute on function public.launch_metrics() to service_role;
