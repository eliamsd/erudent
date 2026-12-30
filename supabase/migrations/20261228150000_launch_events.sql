-- Launch events: signup, first_duel, first_sprint (once per user) and visit (once per user per UTC day).
-- Players can't touch the table; they record their own events through public.log_event.

create table public.events (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  name text not null check (name in ('signup', 'first_duel', 'first_sprint', 'visit')),
  created_at timestamptz not null default now()
);

alter table public.events enable row level security;
revoke all on public.events from anon, authenticated;

create unique index events_once on public.events (user_id, name)
  where name in ('signup', 'first_duel', 'first_sprint');

create unique index events_visit_daily on public.events (user_id, ((created_at at time zone 'utc')::date))
  where name = 'visit';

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
  insert into public.events (user_id, name) values (uid, p_name) on conflict do nothing;
end;
$$;

revoke all on function public.log_event(text) from public, anon;
grant execute on function public.log_event(text) to authenticated, service_role;
