-- Medicine ranked
--
-- A ranked queue per discipline. Math keeps its exact behavior: join_queue() still pairs on
-- profiles.elo, picks math ranked questions and moves profiles in finish_match. The new
-- join_queue(p_discipline) is gated on disciplines.active AND disciplines.ranked; for any
-- discipline other than math it pairs on discipline_ratings (default 900), picks ranked-pool,
-- active questions of that discipline, and finish_match moves only discipline_ratings (K=32).
--
--   private.ranked_discipline(id)                     server only   Gate: invalid_discipline / discipline_disabled.
--   private.pick_questions_for(match, tier, users, d) server only   Ranked picker for one discipline.
--   private.create_match_for(mode, p1, p2, d)         server only   create_match on the discipline rating.
--   private.find_ghost_source_for(uid, elo, d)        server only   find_ghost_source within one discipline.
--   public.join_queue(p_discipline)                   signed in     Ranked queue for one discipline.

-- ---------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------

alter table public.disciplines add column ranked boolean not null default false;
update public.disciplines set ranked = true where id = 'math';

alter table public.matches add column discipline text not null default 'math' references public.disciplines(id);

alter table public.queue add column discipline text not null default 'math' references public.disciplines(id);

-- ---------------------------------------------------------------------
-- Gate
-- ---------------------------------------------------------------------

-- The discipline id if it exists, is active and is ranked. Raises before any write.
create or replace function private.ranked_discipline(p_discipline text)
returns text language plpgsql stable security definer set search_path = public, private, pg_temp as $$
declare
  v_active boolean;
  v_ranked boolean;
begin
  if p_discipline is null or btrim(p_discipline) = '' then raise exception 'invalid_discipline'; end if;
  select d.active, d.ranked into v_active, v_ranked from disciplines d where d.id = p_discipline;
  if not found then raise exception 'invalid_discipline'; end if;
  if not (v_active and v_ranked) then raise exception 'discipline_disabled'; end if;
  return p_discipline;
end
$$;

revoke all on function private.ranked_discipline(text) from public, anon, authenticated;
grant execute on function private.ranked_discipline(text) to service_role;

-- ---------------------------------------------------------------------
-- Picker and match creation
-- ---------------------------------------------------------------------

-- Ranked matches: ranked pool, one discipline. Same order as private.pick_questions.
create or replace function private.pick_questions_for(p_match uuid, p_tier int, p_users uuid[], p_discipline text)
returns void language plpgsql set search_path = public, private, pg_temp as $$
declare
  i int;
  v_tier int;
  v_qid uuid;
begin
  for i in 1..3 loop
    v_tier := least(6, greatest(1, p_tier + i - 2));
    select q.id into v_qid
      from public.questions q
     where q.active and q.pool = 'ranked' and q.discipline = p_discipline and q.tier = v_tier
       and q.id not in (select mq.question_id from public.match_questions mq where mq.match_id = p_match)
     order by exists (select 1 from public.seen_questions s
                       where s.question_id = q.id and s.user_id = any (p_users)),
              random()
     limit 1;
    if v_qid is null then
      raise exception 'no_questions_for_tier %', v_tier;
    end if;
    insert into public.match_questions (match_id, slot, question_id, points)
    values (p_match, (array['A','B','C'])[i], v_qid, i);
  end loop;
end
$$;

-- Starts a live match in one discipline, rated on discipline_ratings (default 900).
create or replace function private.create_match_for(p_mode text, p1 uuid, p2 uuid, p_discipline text)
returns uuid language plpgsql set search_path = public, private, pg_temp as $$
declare
  e1 int;
  e2 int;
  v_avg int;
  v_mid uuid;
begin
  select coalesce((select r.rating from public.discipline_ratings r
                    where r.user_id = p1 and r.discipline = p_discipline), 900) into e1;
  select coalesce((select r.rating from public.discipline_ratings r
                    where r.user_id = p2 and r.discipline = p_discipline), 900) into e2;
  v_avg := round((e1 + e2) / 2.0);
  insert into public.matches (mode, status, avg_elo, discipline, started_at, ends_at)
  values (p_mode, 'active', v_avg, p_discipline, now() + interval '5 seconds', now() + interval '5 minutes 5 seconds')
  returning id into v_mid;
  insert into public.match_players (match_id, user_id, elo_before) values (v_mid, p1, e1), (v_mid, p2, e2);
  perform private.pick_questions_for(v_mid, public.tier_for_elo(v_avg), array[p1, p2], p_discipline);
  return v_mid;
end
$$;

-- ---------------------------------------------------------------------
-- Ghosts
-- ---------------------------------------------------------------------

create or replace function private.find_ghost_source_for(p_uid uuid, p_elo int, p_discipline text)
returns table(match_id uuid, user_id uuid, elo_before int)
language sql stable set search_path = public, private, pg_temp as $$
  select c.match_id, c.user_id, c.elo_before
    from (
      select m.id as match_id, mp.user_id, mp.elo_before, m.finished_at
        from public.match_players mp
        join public.matches m on m.id = mp.match_id
       where not mp.is_ghost
         and mp.elo_before between p_elo - 400 and p_elo + 400
         and mp.user_id <> p_uid
         and m.status = 'finished' and m.mode in ('ranked', 'async') and m.forfeited_by is null
         and m.discipline = p_discipline
         and exists (
           select 1 from public.submissions s where s.match_id = m.id and s.user_id = mp.user_id)
       order by abs(mp.elo_before - p_elo), m.finished_at desc
       limit 200
    ) c
   where not exists (
           select 1 from public.match_questions mq
             join public.seen_questions s on s.question_id = mq.question_id and s.user_id = p_uid
            where mq.match_id = c.match_id)
     and not exists (
           select 1 from public.match_questions mq
             join public.questions q on q.id = mq.question_id
            where mq.match_id = c.match_id and (q.pool <> 'ranked' or not q.active))
   order by abs(c.elo_before - p_elo), c.finished_at desc
   limit 1
$$;

-- Math ghosts only replay math runs.
create or replace function private.find_ghost_source(p_uid uuid, p_elo int)
returns table(match_id uuid, user_id uuid, elo_before int)
language sql stable set search_path = public, private, pg_temp as $$
  select g.match_id, g.user_id, g.elo_before from private.find_ghost_source_for(p_uid, p_elo, 'math') g
$$;

-- The async match takes its discipline from the recorded run.
create or replace function private.start_async_match(
  p_uid uuid, p_elo int, p_src_match uuid, p_src_user uuid, p_src_elo int)
returns uuid language plpgsql set search_path = public, private, pg_temp as $$
declare
  v_mid uuid;
begin
  insert into public.matches (mode, status, avg_elo, source_match_id, ghost_user_id, discipline, started_at, ends_at)
  select 'async', 'active', round((p_elo + p_src_elo) / 2.0), p_src_match, p_src_user, src.discipline,
         now() + interval '5 seconds', now() + interval '5 minutes 5 seconds'
    from public.matches src where src.id = p_src_match
  returning id into v_mid;

  insert into public.match_players (match_id, user_id, elo_before) values (v_mid, p_uid, p_elo);
  insert into public.match_players (match_id, user_id, elo_before, is_ghost) values (v_mid, p_src_user, p_src_elo, true);
  insert into public.match_questions (match_id, slot, question_id, points)
    select v_mid, slot, question_id, points from public.match_questions where match_id = p_src_match;
  return v_mid;
end
$$;

revoke all on function private.find_ghost_source(uuid, int) from public, anon, authenticated;
revoke all on function private.start_async_match(uuid, int, uuid, uuid, int) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- Queues
-- ---------------------------------------------------------------------

-- Ranked math queue. Same as 20261209230000_ghost_search, but the queue row is tagged math and
-- only pairs with other math rows.
create or replace function public.join_queue()
returns uuid language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.require_uid();
  v_elo int;
  q public.queue;
  opp public.queue;
  r record;
  v_src_match uuid;
  v_src_user uuid;
  v_src_elo int;
begin
  perform private.assert_not_banned(uid);
  select elo into v_elo from profiles where id = uid;
  if not found then raise exception 'no_profile'; end if;

  -- pick a ghost before the lock, so the slow scan doesn't hold up everyone else's pairing
  select * into q from queue where user_id = uid;
  if found and q.joined_at <= now() - interval '30 seconds' then
    select g.match_id, g.user_id, g.elo_before into v_src_match, v_src_user, v_src_elo
      from private.find_ghost_source(uid, v_elo) g;
  end if;

  -- one matchmaker at a time keeps pairing simple and race-free
  perform pg_advisory_xact_lock(hashtext('erudent_queue'));

  -- close out any old matches that ran out of time; resume one still in progress
  for r in select m.id, m.ends_at from matches m join match_players mp on mp.match_id = m.id
            where mp.user_id = uid and not mp.is_ghost and m.status = 'active' loop
    if now() >= r.ends_at then
      perform private.finish_match(r.id, null);
    else
      delete from queue where user_id = uid;
      return r.id;
    end if;
  end loop;

  insert into queue (user_id, elo, discipline) values (uid, v_elo, 'math')
  on conflict (user_id) do update set last_poll = now(), elo = excluded.elo, discipline = 'math';
  select * into q from queue where user_id = uid;

  select * into opp from queue o
   where o.user_id <> uid
     and o.discipline = 'math'
     and o.last_poll > now() - interval '10 seconds'
     and abs(o.elo - v_elo) <= case when least(o.joined_at, q.joined_at) <= now() - interval '15 seconds'
                                    then 400 else 200 end
     and not private.is_banned(o.user_id)
   order by abs(o.elo - v_elo), o.joined_at
   limit 1;

  if found then
    delete from queue where user_id in (uid, opp.user_id);
    return private.create_match('ranked', uid, opp.user_id);
  end if;

  if q.joined_at <= now() - interval '30 seconds' and v_src_match is not null
     and exists (select 1 from queue where user_id = uid) then
    delete from queue where user_id = uid;
    return private.start_async_match(uid, v_elo, v_src_match, v_src_user, v_src_elo);
  end if;

  return null;
end
$$;

-- Ranked queue for one discipline. Math hands off to join_queue(); other disciplines pair on
-- discipline_ratings (default 900) with players queued in the same discipline.
create or replace function public.join_queue(p_discipline text)
returns uuid language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.require_uid();
  v_elo int;
  q public.queue;
  opp public.queue;
  r record;
  v_src_match uuid;
  v_src_user uuid;
  v_src_elo int;
begin
  perform private.ranked_discipline(p_discipline);
  if p_discipline = 'math' then
    return public.join_queue();
  end if;

  perform private.assert_not_banned(uid);
  perform 1 from profiles where id = uid;
  if not found then raise exception 'no_profile'; end if;
  select coalesce((select dr.rating from discipline_ratings dr
                    where dr.user_id = uid and dr.discipline = p_discipline), 900) into v_elo;

  -- pick a ghost before the lock, so the slow scan doesn't hold up everyone else's pairing
  select * into q from queue where user_id = uid;
  if found and q.joined_at <= now() - interval '30 seconds' then
    select g.match_id, g.user_id, g.elo_before into v_src_match, v_src_user, v_src_elo
      from private.find_ghost_source_for(uid, v_elo, p_discipline) g;
  end if;

  -- one matchmaker at a time keeps pairing simple and race-free
  perform pg_advisory_xact_lock(hashtext('erudent_queue'));

  -- close out any old matches that ran out of time; resume one still in progress
  for r in select m.id, m.ends_at from matches m join match_players mp on mp.match_id = m.id
            where mp.user_id = uid and not mp.is_ghost and m.status = 'active' loop
    if now() >= r.ends_at then
      perform private.finish_match(r.id, null);
    else
      delete from queue where user_id = uid;
      return r.id;
    end if;
  end loop;

  insert into queue (user_id, elo, discipline) values (uid, v_elo, p_discipline)
  on conflict (user_id) do update set last_poll = now(), elo = excluded.elo, discipline = excluded.discipline;
  select * into q from queue where user_id = uid;

  select * into opp from queue o
   where o.user_id <> uid
     and o.discipline = p_discipline
     and o.last_poll > now() - interval '10 seconds'
     and abs(o.elo - v_elo) <= case when least(o.joined_at, q.joined_at) <= now() - interval '15 seconds'
                                    then 400 else 200 end
     and not private.is_banned(o.user_id)
   order by abs(o.elo - v_elo), o.joined_at
   limit 1;

  if found then
    delete from queue where user_id in (uid, opp.user_id);
    return private.create_match_for('ranked', uid, opp.user_id, p_discipline);
  end if;

  if q.joined_at <= now() - interval '30 seconds' and v_src_match is not null
     and exists (select 1 from queue where user_id = uid) then
    delete from queue where user_id = uid;
    return private.start_async_match(uid, v_elo, v_src_match, v_src_user, v_src_elo);
  end if;

  return null;
end
$$;

revoke all on function public.join_queue(), public.join_queue(text) from public, anon;
grant execute on function public.join_queue(), public.join_queue(text) to authenticated;

-- ---------------------------------------------------------------------
-- Finish
-- ---------------------------------------------------------------------

-- 20261120130000_void_in_finish_match's body. Math is unchanged. In other disciplines, rated
-- modes move discipline_ratings (K=32) for live players only and never touch profiles.
create or replace function private.finish_match(p_match uuid, p_forfeit uuid)
returns void language plpgsql set search_path = public, private, pg_temp as $$
declare
  m public.matches;
  a public.match_players;
  b public.match_players;
  v_winner uuid;
  v_draw boolean := false;
  p public.match_players;
  opp public.match_players;
  v_played int;
  v_k int;
  v_s numeric;
  v_exp numeric;
  v_new int;
  v_rating int;
begin
  select * into m from public.matches where id = p_match for update;
  if m.status <> 'active' then return; end if;

  -- Nobody answered anything in a live duel that ended on time: void. No result, no Elo,
  -- no games played, questions not marked seen. Forfeits are still scored (the leaver loses),
  -- and recorded runs always count: the recorded side did play.
  if p_forfeit is null and m.mode <> 'async'
     and not exists (select 1 from public.submissions s
                       join public.match_players lp on lp.match_id = s.match_id and lp.user_id = s.user_id and not lp.is_ghost
                      where s.match_id = p_match) then
    update public.matches set status = 'void', finished_at = now() where id = p_match;
    update public.match_players set elo_after = elo_before where match_id = p_match and not is_ghost;
    return;
  end if;

  -- live players: points and tiebreak time from their own correct answers
  update public.match_players mp
     set score = coalesce(x.score, 0), tiebreak_ms = coalesce(x.tb, 0)
    from (select s.user_id,
                 sum(mq.points) filter (where s.correct) as score,
                 sum(s.ms_from_start) filter (where s.correct) as tb
            from public.submissions s
            join public.match_questions mq on mq.match_id = s.match_id and mq.slot = s.slot
           where s.match_id = p_match
           group by s.user_id) x
   where mp.match_id = p_match and mp.user_id = x.user_id and not mp.is_ghost;

  -- async ghost: score from the recorded run
  if m.mode = 'async' then
    update public.match_players mp
       set score = coalesce(x.score, 0), tiebreak_ms = coalesce(x.tb, 0)
      from (select sum(mq.points) filter (where s.correct) as score,
                   sum(s.ms_from_start) filter (where s.correct) as tb
              from public.submissions s
              join public.match_questions mq on mq.match_id = s.match_id and mq.slot = s.slot
             where s.match_id = m.source_match_id and s.user_id = m.ghost_user_id) x
     where mp.match_id = p_match and mp.is_ghost;
  end if;

  select * into a from public.match_players where match_id = p_match order by is_ghost, user_id limit 1;
  select * into b from public.match_players where match_id = p_match order by is_ghost, user_id offset 1 limit 1;

  if b.user_id is null then
    -- friend match nobody joined: nothing to score
    update public.matches set status = 'finished', finished_at = now() where id = p_match;
    return;
  end if;

  if p_forfeit is not null then
    v_winner := case when p_forfeit = a.user_id then b.user_id else a.user_id end;
  elsif a.score <> b.score then
    v_winner := case when a.score > b.score then a.user_id else b.user_id end;
  elsif a.score > 0 and a.tiebreak_ms <> b.tiebreak_ms then
    v_winner := case when a.tiebreak_ms < b.tiebreak_ms then a.user_id else b.user_id end;
  else
    v_draw := true;
  end if;

  update public.match_players
     set result = case when v_draw then 'draw' when user_id = v_winner then 'win' else 'loss' end
   where match_id = p_match;

  -- other disciplines: make sure the live players' rating rows exist, then lock them in a fixed order
  if m.discipline <> 'math' and m.mode in ('ranked', 'async') then
    insert into public.discipline_ratings (user_id, discipline)
      select mp.user_id, m.discipline from public.match_players mp where mp.match_id = p_match and not mp.is_ghost
    on conflict do nothing;
    perform 1 from public.discipline_ratings dr
     where dr.discipline = m.discipline
       and dr.user_id in (select mp.user_id from public.match_players mp where mp.match_id = p_match and not mp.is_ghost)
     order by dr.user_id for update;
  end if;

  -- Elo for live players in rated modes
  for p in select * from public.match_players where match_id = p_match and not is_ghost loop
    if m.mode in ('ranked', 'async') and m.discipline <> 'math' then
      select * into opp from public.match_players where match_id = p_match and user_id <> p.user_id;
      select dr.rating into v_rating from public.discipline_ratings dr
       where dr.user_id = p.user_id and dr.discipline = m.discipline;
      v_s   := case when v_draw then 0.5 when p.user_id = v_winner then 1 else 0 end;
      v_exp := 1 / (1 + power(10::numeric, (opp.elo_before - p.elo_before) / 400.0));
      v_new := round(v_rating + 32 * (v_s - v_exp));

      update public.discipline_ratings
         set rating = v_new, games = games + 1, updated_at = now()
       where user_id = p.user_id and discipline = m.discipline;
      update public.match_players set elo_after = v_new where match_id = p_match and user_id = p.user_id;
    elsif m.mode in ('ranked', 'async') then
      select * into opp from public.match_players where match_id = p_match and user_id <> p.user_id;
      select matches_played into v_played from public.profiles where id = p.user_id;
      v_k   := case when v_played < 10 then 80 else 20 end;
      v_s   := case when v_draw then 0.5 when p.user_id = v_winner then 1 else 0 end;
      v_exp := 1 / (1 + power(10::numeric, (opp.elo_before - p.elo_before) / 400.0));
      v_new := greatest(100, round(p.elo_before + v_k * (v_s - v_exp)));

      update public.match_players set elo_after = v_new where match_id = p_match and user_id = p.user_id;
      update public.profiles
         set elo = v_new,
             matches_played = matches_played + 1,
             wins   = wins   + (case when v_s = 1   then 1 else 0 end),
             losses = losses + (case when v_s = 0   then 1 else 0 end),
             draws  = draws  + (case when v_s = 0.5 then 1 else 0 end)
       where id = p.user_id;
    else
      update public.match_players set elo_after = elo_before where match_id = p_match and user_id = p.user_id;
    end if;

    insert into public.seen_questions (user_id, question_id)
      select p.user_id, question_id from public.match_questions where match_id = p_match
    on conflict do nothing;
  end loop;

  update public.matches
     set status = 'finished', finished_at = now(), forfeited_by = p_forfeit
   where id = p_match;
end
$$;

revoke all on function private.finish_match(uuid, uuid) from public, anon, authenticated;

revoke all on function private.pick_questions_for(uuid, int, uuid[], text) from public, anon, authenticated;
revoke all on function private.create_match_for(text, uuid, uuid, text) from public, anon, authenticated;
revoke all on function private.find_ghost_source_for(uuid, int, text) from public, anon, authenticated;
