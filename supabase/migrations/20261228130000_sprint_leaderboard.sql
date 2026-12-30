-- Sprint leaderboard
--
--   get_sprint_leaderboard(preset, period, limit)   anyone   Best verified Sprint score per player for one
--                                                            preset, all time or this ISO week (UTC).
--
-- Only verified runs count. Banned players are left out before ranking, so places stay dense.
-- Players are ordered by best score, then the earliest time they reached it, then username.
-- A player's best run is their highest score; on a tie, their earliest run.
-- 'week' starts on Monday 00:00 UTC. A verified run with no submitted_at never counts for 'week'.
-- An unknown preset returns no rows. A period other than 'all' or 'week' raises invalid_period.
-- Returns only place, username, best_score, runs and achieved_at: never ids, seeds, settings or logs.

create index if not exists sprint_runs_leaderboard_idx
  on public.sprint_runs (preset, score desc, submitted_at) where status = 'verified';

create function public.get_sprint_leaderboard(
  p_preset text default 'zetamac',
  p_period text default 'all',
  p_limit int default 100
)
returns table(place bigint, username text, best_score int, runs int, achieved_at timestamptz)
language plpgsql stable security definer set search_path = public, private, pg_temp as $$
declare
  v_since timestamptz;
begin
  if p_period is null or p_period not in ('all', 'week') then
    raise exception 'invalid_period';
  end if;

  if p_period = 'week' then
    v_since := date_trunc('week', now() at time zone 'utc') at time zone 'utc';
  end if;

  return query
  with eligible as (
    select r.id, r.user_id, r.score, r.submitted_at
      from public.sprint_runs r
     where r.status = 'verified'
       and r.preset = p_preset
       and (v_since is null or r.submitted_at >= v_since)
       and not private.is_banned(r.user_id)
  ),
  best as (
    select distinct on (e.user_id) e.user_id, e.score, e.submitted_at
      from eligible e
     order by e.user_id, e.score desc, e.submitted_at asc nulls last, e.id
  ),
  counts as (
    select e.user_id, count(*)::int as n
      from eligible e
     group by e.user_id
  ),
  placed as (
    select row_number() over (order by b.score desc, b.submitted_at asc nulls last, p.username) as pl,
           p.username as uname, b.score as score, c.n as n, b.submitted_at as at
      from best b
      join counts c on c.user_id = b.user_id
      join public.profiles p on p.id = b.user_id
  )
  select x.pl, x.uname, x.score, x.n, x.at
    from placed x
   order by x.pl
   limit least(greatest(p_limit, 1), 100);
end
$$;

revoke execute on function public.get_sprint_leaderboard(text, text, int) from public;
grant execute on function public.get_sprint_leaderboard(text, text, int) to anon, authenticated;
