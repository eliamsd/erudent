-- Answer formats: normalize_answer now accepts, besides integers and fractions,
--   exact decimals        "0.75" -> "3/4", ".5" -> "1/2", "-1.25" -> "-5/4" ("1." is invalid)
--   thousands commas      "1,000" -> "1000", "1,000.5" -> "2001/2" (only in integers and decimal whole parts)
--   mixed numbers         "1 1/2" -> "3/2", "-1 1/2" -> "-3/2" (fraction part unsigned)
--   a leading +, spaces around the slash, unicode minus (−) and fraction slash (⁄).
-- Everything else ("1e3", "1,00", "1 000", "3/0", over 40 characters) returns null.
-- Must stay identical to normalizeAnswer in src/lib/answers.ts.
-- The search_path lives inside the definition: create or replace resets proconfig.
create or replace function public.normalize_answer(p text)
returns text language plpgsql immutable
set search_path = public, private, pg_temp
as $$
declare
  s text;
  m text[];
  n numeric;
  d numeric;
  g numeric;
begin
  if p is null then return null; end if;
  s := replace(replace(p, '−', '-'), '⁄', '/');
  s := regexp_replace(s, '^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$', '', 'g');
  if length(s) > 40 then return null; end if;
  s := regexp_replace(s, '[ \t\n\r\f\v]*/[ \t\n\r\f\v]*', '/', 'g');

  if s ~ '^[+-]?([0-9]+|[0-9]{1,3}(,[0-9]{3})+)$' then
    -- integer
    m := regexp_match(s, '^([+-]?)(.*)$');
    n := replace(m[2], ',', '')::numeric;
    if m[1] = '-' then n := -n; end if;
    d := 1;
  elsif s ~ '^[+-]?([0-9]+|[0-9]{1,3}(,[0-9]{3})+)?\.[0-9]+$' then
    -- exact decimal: digits without the point over 10^fraction digits
    m := regexp_match(s, '^([+-]?)([0-9,]*)\.([0-9]+)$');
    n := (replace(m[2], ',', '') || m[3])::numeric;
    if m[1] = '-' then n := -n; end if;
    d := ('1' || repeat('0', length(m[3])))::numeric;
  elsif s ~ '^[+-]?[0-9]+/[+-]?[0-9]+$' then
    -- fraction
    m := regexp_match(s, '^([+-]?[0-9]+)/([+-]?[0-9]+)$');
    n := m[1]::numeric;
    d := m[2]::numeric;
  elsif s ~ '^[+-]?[0-9]+ +[0-9]+/[0-9]+$' then
    -- mixed number
    m := regexp_match(s, '^([+-]?)([0-9]+) +([0-9]+)/([0-9]+)$');
    d := m[4]::numeric;
    n := m[2]::numeric * d + m[3]::numeric;
    if m[1] = '-' then n := -n; end if;
  else
    return null;
  end if;

  if d = 0 then return null; end if;
  if d < 0 then n := -n; d := -d; end if;
  g := gcd(abs(n), d);
  n := div(n, g);
  d := div(d, g);
  if d = 1 then return n::text; end if;
  return n::text || '/' || d::text;
end
$$;

grant execute on function public.normalize_answer(text) to anon, authenticated;
