-- Account deletion
--
-- 1. Opponents keep their history: match_players.user_id, matches.ghost_user_id,
--    matches.forfeited_by, reports.reported_user_id and algo_matches.winner now become null when
--    the profile is deleted, instead of cascading away or blocking the delete. match_players gets
--    a surrogate id primary key; (match_id, user_id) stays a plain UNIQUE constraint so
--    ON CONFLICT (match_id, user_id) upserts keep working (nulls don't collide).
-- 2. public.delete_account_data(uid): service_role only, idempotent. Refuses with 'live_duel'
--    while the player is in an active match as a live (non-ghost) player. Records a keyed hash of
--    a banned player's email before the profile (and its bans) go, removes the player's data and
--    waitlist row, then deletes the profile. The server deletes the auth.users row afterwards.
-- 3. A BEFORE INSERT trigger on auth.users refuses a signup whose email hash is banned
--    ('email_banned').
-- 4. The ghost picker skips runs of deleted players.
--
-- Emails are read as to_jsonb(row) ->> 'email' so this works against auth.users stubs without an
-- email column. The HMAC is plain SQL over core sha256(): pgcrypto isn't assumed.

-- ---------------------------------------------------------------------
-- match_players: surrogate key, nullable user, set null on delete
-- ---------------------------------------------------------------------

alter table public.match_players add column id bigint generated always as identity;

do $$
declare
  r record;
begin
  for r in select conname from pg_constraint
            where conrelid = 'public.match_players'::regclass and contype = 'p' loop
    execute format('alter table public.match_players drop constraint %I', r.conname);
  end loop;
end $$;

alter table public.match_players add primary key (id);
alter table public.match_players add constraint match_players_match_user_key unique (match_id, user_id);
alter table public.match_players alter column user_id drop not null;

-- Drop the existing FK from each (table, column) to profiles, whatever it's called, then re-add it
-- with on delete set null.
do $$
declare
  t record;
  r record;
begin
  for t in select * from (values
             ('public.match_players', 'user_id'),
             ('public.matches', 'ghost_user_id'),
             ('public.matches', 'forfeited_by'),
             ('public.reports', 'reported_user_id'),
             ('public.algo_matches', 'winner')) v(tbl, col) loop
    for r in select c.conname
               from pg_constraint c
               join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
              where c.contype = 'f' and c.conrelid = t.tbl::regclass
                and c.confrelid = 'public.profiles'::regclass
                and array_length(c.conkey, 1) = 1 and a.attname = t.col loop
      execute format('alter table %s drop constraint %I', t.tbl, r.conname);
    end loop;
    execute format('alter table %s add foreign key (%I) references public.profiles(id) on delete set null',
                   t.tbl, t.col);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- Keyed email hashes
-- ---------------------------------------------------------------------

create table private.email_hash_key (
  id  boolean primary key default true check (id),
  key bytea not null
);
alter table private.email_hash_key enable row level security;
revoke all on private.email_hash_key from public, anon, authenticated;

insert into private.email_hash_key (key)
values (sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')))
on conflict (id) do nothing;

-- HMAC-SHA256 (RFC 2104) over core sha256().
create or replace function private.hmac_sha256(p_key bytea, p_msg bytea)
returns bytea language plpgsql immutable set search_path = public, private, pg_temp as $$
declare
  k bytea := p_key;
  ipad bytea;
  opad bytea;
begin
  if length(k) > 64 then k := sha256(k); end if;
  if length(k) < 64 then k := k || decode(repeat('00', 64 - length(k)), 'hex'); end if;
  ipad := k;
  opad := k;
  for i in 0..63 loop
    ipad := set_byte(ipad, i, get_byte(k, i) # 54);  -- 0x36
    opad := set_byte(opad, i, get_byte(k, i) # 92);  -- 0x5c
  end loop;
  return sha256(opad || sha256(ipad || p_msg));
end
$$;

create or replace function private.email_hash(p_email text)
returns text language plpgsql stable security definer set search_path = public, private, pg_temp as $$
declare
  v_key bytea;
begin
  if p_email is null or trim(p_email) = '' then return null; end if;
  select k.key into v_key from private.email_hash_key k where k.id;
  return encode(private.hmac_sha256(v_key, convert_to(lower(trim(p_email)), 'UTF8')), 'hex');
end
$$;

revoke all on function private.hmac_sha256(bytea, bytea) from public, anon, authenticated;
revoke all on function private.email_hash(text) from public, anon, authenticated;

create table private.banned_email_hashes (
  hash      text primary key,
  banned_at timestamptz not null default now()
);
alter table private.banned_email_hashes enable row level security;
revoke all on private.banned_email_hashes from public, anon, authenticated;
grant all on private.banned_email_hashes to service_role;

-- ---------------------------------------------------------------------
-- delete_account_data
-- ---------------------------------------------------------------------

create or replace function public.delete_account_data(p_uid uuid)
returns void language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  v_email text;
  v_has_profile boolean;
begin
  -- lock the profile first, so a match can't start for it while we check
  perform 1 from public.profiles where id = p_uid for update;
  v_has_profile := found;

  if exists (select 1 from public.match_players mp
               join public.matches m on m.id = mp.match_id
              where mp.user_id = p_uid and not mp.is_ghost and m.status = 'active') then
    raise exception 'live_duel';
  end if;

  select to_jsonb(u) ->> 'email' into v_email from auth.users u where u.id = p_uid;

  -- bans cascade from profiles, so record the hash before the profile goes
  if v_has_profile and v_email is not null and private.is_banned(p_uid) then
    insert into private.banned_email_hashes (hash)
    select h from (select private.email_hash(v_email) as h) x where h is not null
    on conflict (hash) do nothing;
  end if;

  delete from public.queue where user_id = p_uid;
  delete from public.practice_state where user_id = p_uid;
  delete from public.practice_attempts where user_id = p_uid;
  delete from public.sprint_runs where user_id = p_uid;
  delete from public.events where user_id = p_uid;
  delete from private.media_reviews where user_id = p_uid;
  delete from private.username_flags where user_id = p_uid;

  -- friend matches still waiting with only this player in them
  delete from public.matches m
   where m.status = 'waiting'
     and exists (select 1 from public.match_players mp where mp.match_id = m.id and mp.user_id = p_uid)
     and not exists (select 1 from public.match_players mp
                      where mp.match_id = m.id and mp.user_id is distinct from p_uid);

  if v_email is not null then
    delete from public.waitlist where email = lower(trim(v_email));
  end if;

  -- the FKs null this player out of everyone else's history
  delete from public.profiles where id = p_uid;
end
$$;

revoke all on function public.delete_account_data(uuid) from public, anon, authenticated;
grant execute on function public.delete_account_data(uuid) to service_role;

-- ---------------------------------------------------------------------
-- Banned emails can't sign up again
-- ---------------------------------------------------------------------

create or replace function private.block_banned_signup()
returns trigger language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  v_email text := to_jsonb(new) ->> 'email';
begin
  if v_email is not null
     and exists (select 1 from private.banned_email_hashes b where b.hash = private.email_hash(v_email)) then
    raise exception 'email_banned';
  end if;
  return new;
end
$$;

revoke all on function private.block_banned_signup() from public, anon, authenticated;

create trigger users_block_banned_signup
  before insert on auth.users
  for each row execute function private.block_banned_signup();

-- ---------------------------------------------------------------------
-- Ghosts: skip runs of deleted players
-- ---------------------------------------------------------------------

-- 20261229120000_medicine_ranked's body, plus a live-profile check on the recorded player.
create or replace function private.find_ghost_source_for(p_uid uuid, p_elo int, p_discipline text)
returns table(match_id uuid, user_id uuid, elo_before int)
language sql stable set search_path = public, private, pg_temp as $$
  select c.match_id, c.user_id, c.elo_before
    from (
      select m.id as match_id, mp.user_id, mp.elo_before, m.finished_at
        from public.match_players mp
        join public.matches m on m.id = mp.match_id
       where not mp.is_ghost
         and mp.user_id is not null
         and exists (select 1 from public.profiles pr where pr.id = mp.user_id)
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

revoke all on function private.find_ghost_source_for(uuid, int, text) from public, anon, authenticated;
