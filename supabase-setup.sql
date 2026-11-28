-- Run this once in Supabase: SQL Editor -> New query -> paste -> Run.
-- It creates the two tables and locks them so each signed-in user can only
-- ever see and change their own rows (Row Level Security).

create table if not exists public.sprints (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name        text not null,
  start_date  date not null,
  end_date    date not null,
  goal        text,
  created_at  timestamptz not null default now()
);

create table if not exists public.tasks (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users(id) on delete cascade,
  sprint_id     uuid references public.sprints(id) on delete set null,
  title         text not null,
  notes         text,
  due_date      date,
  priority      text not null default 'medium' check (priority in ('low', 'medium', 'high')),
  status        text not null default 'todo'   check (status in ('todo', 'doing', 'done')),
  completed_at  timestamptz,
  created_at    timestamptz not null default now()
);

-- Let signed-in users reach these tables through the Data API
-- (needed if "automatically expose new tables" was left off).
-- Row Level Security below still limits each user to their own rows.
grant select, insert, update, delete on public.sprints, public.tasks to authenticated;

alter table public.sprints enable row level security;
alter table public.tasks   enable row level security;

create policy "Users manage their own sprints" on public.sprints
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Users manage their own tasks" on public.tasks
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create index if not exists tasks_user_idx   on public.tasks (user_id);
create index if not exists tasks_sprint_idx on public.tasks (sprint_id);
create index if not exists sprints_user_idx on public.sprints (user_id);
