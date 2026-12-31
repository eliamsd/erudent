-- public.ghost_available(): signed in only. Returns one boolean: whether a recorded ghost run would
-- fit the caller right now, at their current profiles.elo. It reuses private.find_ghost_source (the
-- same predicate join_queue uses), so the answer can't drift from the real search. It returns no
-- player, match or question ids. Rate limited to 60 calls per user per minute; past that it raises
-- 'rate_limited'. Volatile on purpose, because rate_limit writes. A caller with no profile gets false.

create or replace function public.ghost_available()
returns boolean language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.require_uid();
  v_elo int;
begin
  perform private.rate_limit('ghost_available', uid::text, 60, interval '1 minute');
  select elo into v_elo from profiles where id = uid;
  if not found then return false; end if;
  return exists (select 1 from private.find_ghost_source(uid, v_elo));
end $$;

revoke all on function public.ghost_available() from public, anon;
grant execute on function public.ghost_available() to authenticated;
