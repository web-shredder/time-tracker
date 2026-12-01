-- Timesheet reminders: a weekly email to each person who tracks time and has logged less than
-- their capacity for the week (less time off and holidays) by more than a threshold. The job is
-- src/server/reminders/job.ts, called every hour by /api/cron/reminders; it sends in each
-- workspace's time zone on the chosen day from the chosen hour.
--
-- 1. Workspace settings (owner and admin, through the workspaces_update policy, 0002):
--    reminder_enabled            off by default
--    reminder_weekday            0 Sunday to 6 Saturday; 5 (Friday) by default
--    reminder_hour               local hour, 0 to 23; 15 by default
--    reminder_threshold_percent  remind when logged hours are short of capacity by more than this
-- 2. member_prefs.reminder_off: a person turns their own reminder off (member_prefs policies, 0023).
-- 3. reminder_sends: one row per person and week (unique), so a rerun sends nothing twice. Only
--    the job (service role) writes it; owners and admins read their workspace's rows, a person
--    reads their own.

alter table public.workspaces
  add column reminder_enabled boolean not null default false,
  add column reminder_weekday smallint not null default 5 check (reminder_weekday between 0 and 6),
  add column reminder_hour smallint not null default 15 check (reminder_hour between 0 and 23),
  add column reminder_threshold_percent smallint not null default 10 check (reminder_threshold_percent between 0 and 90);

alter table public.member_prefs add column reminder_off boolean not null default false;

create table public.reminder_sends (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  member_id uuid not null,
  week_start date not null,
  status text not null check (status in ('sending', 'sent', 'pending', 'failed', 'no_provider', 'unconfirmed')),
  idempotency_key text not null,
  logged_minutes int not null,
  capacity_minutes int not null,
  message_id text,
  error text,
  first_try_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (member_id, week_start),
  foreign key (workspace_id, member_id) references public.members (workspace_id, id) on delete cascade
);

create index reminder_sends_workspace_idx on public.reminder_sends (workspace_id, week_start);

alter table public.reminder_sends enable row level security;

create policy reminder_sends_select on public.reminder_sends
  for select to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin') or (select app.is_own_member(member_id)));

revoke all on public.reminder_sends from anon, authenticated;
grant select on public.reminder_sends to authenticated;
grant all on public.reminder_sends to service_role;
