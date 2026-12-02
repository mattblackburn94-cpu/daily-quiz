-- Daily Quiz database: player profiles, daily scores and rankings.
-- Paste this whole file into Supabase → SQL Editor → New query, then press Run.
-- It is safe to run again: it only creates things that don't exist yet.

-- One row per player, created automatically when they sign up.
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 30),
  created_at timestamptz not null default now()
);

-- One score per player per day. The first finished attempt is the one that counts.
create table if not exists public.scores (
  user_id uuid not null references auth.users (id) on delete cascade,
  quiz_date date not null,
  score int not null,
  max_score int not null,
  rounds jsonb not null default '[]',
  created_at timestamptz not null default now(),
  primary key (user_id, quiz_date)
);
create index if not exists scores_by_day on public.scores (quiz_date, score);

alter table public.profiles enable row level security;
alter table public.scores enable row level security;

-- Players can read and rename their own profile, and read their own scores.
-- Scores can only be added through submit_score() below, never edited.
drop policy if exists "read own profile" on public.profiles;
create policy "read own profile" on public.profiles for select using (auth.uid() = id);
drop policy if exists "rename own profile" on public.profiles;
create policy "rename own profile" on public.profiles for update using (auth.uid() = id);
drop policy if exists "read own scores" on public.scores;
create policy "read own scores" on public.scores for select using (auth.uid() = user_id);

-- Create a profile when someone signs up, using the name they chose.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name)
  values (
    new.id,
    left(coalesce(nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''), 'Player'), 30)
  )
  on conflict (id) do nothing;
  return new;
end;
$$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- How the signed-in player's score for a day compares with everyone else's.
create or replace function public.quiz_rank(d date)
returns json language sql stable security definer set search_path = '' as $$
  with mine as (
    select score, max_score from public.scores where user_id = auth.uid() and quiz_date = d
  ), day as (
    select score from public.scores where quiz_date = d
  )
  select case when not exists (select 1 from mine) then null else json_build_object(
    'score', (select score from mine),
    'max', (select max_score from mine),
    'players', (select count(*) from day),
    'beaten', (select count(*) from day where score < (select score from mine)),
    'tied', (select count(*) - 1 from day where score = (select score from mine))
  ) end;
$$;

-- Save today's score (only once per day) and return the ranking.
create or replace function public.submit_score(d date, s int, mx int, detail jsonb)
returns json language plpgsql security definer set search_path = '' as $$
declare
  uk_today date := (now() at time zone 'Europe/London')::date;
begin
  if auth.uid() is null then
    raise exception 'Sign in to save your score';
  end if;
  -- Only today's quiz (or yesterday's, for anyone finishing around midnight) counts
  if d not between uk_today - 1 and uk_today then
    raise exception 'Scores can only be saved for today''s quiz';
  end if;
  if mx < 1 or mx > 10000 or s < 0 or s > mx then
    raise exception 'Score out of range';
  end if;
  insert into public.scores (user_id, quiz_date, score, max_score, rounds)
  values (auth.uid(), d, s, mx, coalesce(detail, '[]'::jsonb))
  on conflict (user_id, quiz_date) do nothing;
  return public.quiz_rank(d);
end;
$$;

revoke all on function public.submit_score(date, int, int, jsonb) from public, anon;
grant execute on function public.submit_score(date, int, int, jsonb) to authenticated;
revoke all on function public.quiz_rank(date) from public, anon;
grant execute on function public.quiz_rank(date) to authenticated;
