-- Server-side launch events
--
--   first_duel   - a ranked or async match moves to 'finished'; one row per non-ghost player.
--   first_sprint - a Sprint run moves to 'verified'; one row for the run's owner.
--
-- Both insert with on conflict do nothing, so the events_once index keeps them to one per user
-- (also when the client already logged them via log_event). These are AFTER UPDATE triggers
-- only: no existing finish or verify routine is redefined. A logging failure only raises a
-- warning, so it never rolls back the match finish or the run verification.

create function private.log_first_duel()
returns trigger language plpgsql security definer set search_path = public, private, pg_temp as $$
begin
  begin
    insert into public.events (user_id, name)
    select mp.user_id, 'first_duel'
      from public.match_players mp
     where mp.match_id = new.id and not mp.is_ghost
    on conflict do nothing;
  exception when others then
    raise warning 'log_first_duel failed for match %: %', new.id, sqlerrm;
  end;
  return new;
end
$$;

create trigger matches_log_first_duel
  after update of status on public.matches
  for each row when (new.status = 'finished' and old.status is distinct from new.status and new.mode in ('ranked', 'async'))
  execute function private.log_first_duel();

create function private.log_first_sprint()
returns trigger language plpgsql security definer set search_path = public, private, pg_temp as $$
begin
  begin
    insert into public.events (user_id, name)
    values (new.user_id, 'first_sprint')
    on conflict do nothing;
  exception when others then
    raise warning 'log_first_sprint failed for run %: %', new.id, sqlerrm;
  end;
  return new;
end
$$;

create trigger sprint_runs_log_first_sprint
  after update of status on public.sprint_runs
  for each row when (new.status = 'verified' and old.status is distinct from new.status)
  execute function private.log_first_sprint();

revoke all on function private.log_first_duel(), private.log_first_sprint() from public, anon, authenticated;
