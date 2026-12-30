-- Optional contest level for math questions (amc10 | amc12 | aime). Existing rows stay null.
alter table public.questions add column if not exists level text;
alter table public.questions add constraint questions_level_check
  check (level is null or level in ('amc10', 'amc12', 'aime'));
