-- Ghost pool report
--
-- A read-only report of how deep the ghost fallback's pool is. For each 100-Elo band from 800 to
-- 1600 (lows 800..1500, 8 rows) it counts the recorded runs that private.find_ghost_source could
-- pick for a player whose Elo sits at the band's middle (band_low + 50). It changes and seeds no data.
--
-- A usable run mirrors find_ghost_source (20261209230000_ghost_search.sql): a non-ghost
-- match_players row of a finished, unforfeited ranked/async match, with at least one submission
-- from that player, elo_before within 400 of the band middle (inclusive), and no match question
-- outside the active ranked pool. The per-player seen_questions filter, the excluded caller and
-- the 200-candidate cap are not modelled, so `thin` is advisory.
--
-- Only aggregate counts come back: no user ids, usernames, match ids or question ids.
--
--   public.ghost_pool_report(p_min)                  service_role only   Usable runs per Elo band.

create function public.ghost_pool_report(p_min int default 5)
returns table(band_low int, band_high int, usable_runs int, distinct_players int, thin boolean)
language sql stable security definer set search_path = public, private, pg_temp as $$
  select b.band_low,
         b.band_low + 100 as band_high,
         count(r.match_id)::int as usable_runs,
         count(distinct r.user_id)::int as distinct_players,
         count(r.match_id) < p_min as thin
    from generate_series(800, 1500, 100) as b(band_low)
    left join (
      select mp.match_id, mp.user_id, mp.elo_before
        from public.match_players mp
        join public.matches m on m.id = mp.match_id
       where not mp.is_ghost
         and m.status = 'finished' and m.mode in ('ranked', 'async') and m.forfeited_by is null
         and exists (
           select 1 from public.submissions s where s.match_id = m.id and s.user_id = mp.user_id)
         and not exists (
           select 1 from public.match_questions mq
             join public.questions q on q.id = mq.question_id
            where mq.match_id = m.id and (q.pool <> 'ranked' or not q.active))
    ) r on r.elo_before between b.band_low + 50 - 400 and b.band_low + 50 + 400
   group by b.band_low
   order by b.band_low
$$;

revoke all on function public.ghost_pool_report(int) from public, anon, authenticated;
grant execute on function public.ghost_pool_report(int) to service_role;
