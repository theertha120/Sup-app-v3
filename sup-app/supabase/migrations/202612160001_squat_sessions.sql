-- Matches the SQL supplied for manual creation in Supabase SQL Editor.
-- Safe to apply when those tables already exist; no data is removed.
begin;
create table if not exists public.squat_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  total_duration_ms bigint not null default 0 check (total_duration_ms >= 0),
  squat_count integer not null default 0 check (squat_count >= 0),
  form_counts jsonb not null default '{}'::jsonb check (jsonb_typeof(form_counts) = 'object'),
  is_completed_session boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ended_at is null or ended_at >= started_at)
);
create index if not exists squat_sessions_user_started_idx
  on public.squat_sessions (user_id, started_at desc);
create table if not exists public.squat_daily (
  user_id uuid not null references auth.users(id) on delete cascade,
  date date not null,
  session_count integer not null default 0 check (session_count >= 0),
  squat_count integer not null default 0 check (squat_count >= 0),
  total_duration_ms bigint not null default 0 check (total_duration_ms >= 0),
  form_counts jsonb not null default '{}'::jsonb check (jsonb_typeof(form_counts) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (user_id, date)
);
alter table public.squat_sessions enable row level security;
alter table public.squat_daily enable row level security;
revoke all on public.squat_sessions, public.squat_daily from anon;
grant select, insert, update on public.squat_sessions, public.squat_daily to authenticated;
drop policy if exists "Own squat sessions" on public.squat_sessions;
create policy "Own squat sessions" on public.squat_sessions for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "Own squat daily summaries" on public.squat_daily;
create policy "Own squat daily summaries" on public.squat_daily for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
commit;
