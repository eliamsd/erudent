-- =====================================================================
-- Profile theme: the player's saved color theme
--
--   theme   'black' | 'slate' | 'moss' | 'clay' | 'plum' | 'paper', or null.
--           Null means Device (follow the system setting). No default.
--
--   set_my_theme(theme)   signed in   Your own row only. Null clears it. Returns the stored value.
--   my_player()           signed in   Now also returns theme, as its last column.
--
-- get_profile and the duel cards don't expose theme. There is no UPDATE grant
-- on profiles, so set_my_theme is the only write path for clients.
-- =====================================================================

alter table public.profiles
  add column theme text
  constraint profiles_theme_valid check (theme in ('black', 'slate', 'moss', 'clay', 'plum', 'paper'));

create function public.set_my_theme(p_theme text)
returns text language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  v text;
begin
  if auth.uid() is null then
    raise exception 'not signed in';
  end if;
  if p_theme is not null and p_theme not in ('black', 'slate', 'moss', 'clay', 'plum', 'paper') then
    raise exception 'unknown theme';
  end if;
  update public.profiles set theme = p_theme where id = auth.uid() returning theme into v;
  if not found then
    raise exception 'no profile';
  end if;
  return v;
end;
$$;

drop function public.my_player();
create function public.my_player()
returns table (id uuid, username text, elo int, matches_played int, wins int, losses int, draws int, needs_rename boolean,
               banner text, accent int, tagline text, avatar_path text, banner_path text,
               avatar_review text, banner_review text, theme text)
language sql stable security definer set search_path = public, private, pg_temp as $$
  select p.id, p.username, p.elo, p.matches_played, p.wins, p.losses, p.draws,
         exists (select 1 from private.username_flags f where f.user_id = p.id),
         p.banner, p.accent, p.tagline, p.avatar_path, p.banner_path,
         private.my_review_state(p.id, 'avatar'), private.my_review_state(p.id, 'banner'),
         p.theme
    from public.profiles p
   where p.id = auth.uid();
$$;


-- ---------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------

revoke all on function public.set_my_theme(text), public.my_player() from public, anon, authenticated;
grant execute on function public.set_my_theme(text), public.my_player() to authenticated;
grant execute on all functions in schema public to service_role;
