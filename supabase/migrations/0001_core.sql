-- Core tables. Each table with workspace data has workspace_id and row-level security.
-- Child rows reference parents by (workspace_id, id), so a row cannot point at a row in another workspace.
-- Rates that only some roles may read live in their own tables (project_rates, project_member_rates,
-- member_rates, retainer_terms, time_entry_money) so each table's policies decide who reads them.

create extension if not exists citext;

create type public.member_role as enum ('owner', 'admin', 'manager', 'member');
create type public.project_type as enum ('retainer', 'fixed_fee', 'hourly', 'internal', 'time_off');
create type public.rate_kind as enum ('billable', 'cost');
create type public.entry_source as enum ('manual', 'timer', 'calendar', 'import');

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique,
  timezone text not null default 'America/Chicago',
  week_starts_on smallint not null default 1 check (week_starts_on in (0, 1)),
  notes_required boolean not null default true,
  billable_target_pct smallint not null default 75 check (billable_target_pct between 0 and 100),
  created_at timestamptz not null default now()
);

create table public.workspace_domains (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  domain text not null,
  created_at timestamptz not null default now(),
  primary key (workspace_id, domain)
);

create table public.members (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid references auth.users (id) on delete set null,
  email citext not null,
  name text not null default '',
  role public.member_role not null default 'member',
  weekly_capacity_minutes int not null default 2400 check (weekly_capacity_minutes >= 0),
  archived_at timestamptz,
  harvest_id bigint,
  created_at timestamptz not null default now(),
  unique (workspace_id, email),
  unique (workspace_id, id),
  unique (workspace_id, harvest_id)
);
create index members_user_id_idx on public.members (user_id);

create table public.clients (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null,
  archived_at timestamptz,
  harvest_id bigint,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, harvest_id)
);

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  client_id uuid not null,
  name text not null,
  type public.project_type not null,
  budget_minutes int check (budget_minutes >= 0),
  budget_cents bigint check (budget_cents >= 0),
  starts_on date,
  ends_on date,
  open_to_all boolean not null default false,
  archived_at timestamptz,
  harvest_id bigint,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, harvest_id),
  foreign key (workspace_id, client_id) references public.clients (workspace_id, id),
  check (ends_on is null or starts_on is null or ends_on >= starts_on)
);

-- One billable rate for the whole project. Readable by owner, admin and manager.
create table public.project_rates (
  project_id uuid primary key references public.projects (id) on delete cascade,
  workspace_id uuid not null,
  rate_cents int not null check (rate_cents >= 0),
  created_at timestamptz not null default now(),
  foreign key (workspace_id, project_id) references public.projects (workspace_id, id) on delete cascade
);

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null,
  billable_default boolean not null default true,
  add_to_new_projects boolean not null default false,
  archived_at timestamptz,
  harvest_id bigint,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, harvest_id)
);

create table public.project_tasks (
  project_id uuid not null,
  task_id uuid not null,
  workspace_id uuid not null,
  billable boolean,
  created_at timestamptz not null default now(),
  primary key (project_id, task_id),
  foreign key (workspace_id, project_id) references public.projects (workspace_id, id) on delete cascade,
  foreign key (workspace_id, task_id) references public.tasks (workspace_id, id) on delete cascade
);

create table public.project_members (
  project_id uuid not null,
  member_id uuid not null,
  workspace_id uuid not null,
  is_manager boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (project_id, member_id),
  foreign key (workspace_id, project_id) references public.projects (workspace_id, id) on delete cascade,
  foreign key (workspace_id, member_id) references public.members (workspace_id, id) on delete cascade
);
create index project_members_member_idx on public.project_members (member_id);

-- A billable rate for one person on one project. Readable by owner, admin and manager.
create table public.project_member_rates (
  project_id uuid not null,
  member_id uuid not null,
  workspace_id uuid not null,
  rate_cents int not null check (rate_cents >= 0),
  created_at timestamptz not null default now(),
  primary key (project_id, member_id),
  foreign key (project_id, member_id) references public.project_members (project_id, member_id) on delete cascade,
  foreign key (workspace_id, project_id) references public.projects (workspace_id, id) on delete cascade
);

create table public.member_rates (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  member_id uuid not null,
  kind public.rate_kind not null,
  cents int not null check (cents >= 0),
  effective_from date not null,
  created_at timestamptz not null default now(),
  unique (member_id, kind, effective_from),
  foreign key (workspace_id, member_id) references public.members (workspace_id, id) on delete cascade
);

create table public.retainer_terms (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  project_id uuid not null,
  effective_from date not null,
  monthly_minutes int not null check (monthly_minutes >= 0),
  monthly_fee_cents bigint check (monthly_fee_cents >= 0),
  rollover_months smallint not null default 0 check (rollover_months between 0 and 3),
  created_at timestamptz not null default now(),
  unique (project_id, effective_from),
  foreign key (workspace_id, project_id) references public.projects (workspace_id, id) on delete cascade
);

create table public.time_entries (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  member_id uuid not null,
  project_id uuid not null,
  task_id uuid not null,
  entry_date date not null,
  minutes int not null check (minutes between 1 and 1440),
  note text not null default '',
  starts_at timestamptz,
  ends_at timestamptz,
  billable boolean not null, -- filled from project_tasks by a trigger when the insert leaves it null
  source public.entry_source not null default 'manual',
  harvest_id bigint,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, harvest_id),
  foreign key (workspace_id) references public.workspaces (id) on delete cascade,
  foreign key (workspace_id, member_id) references public.members (workspace_id, id),
  foreign key (workspace_id, project_id) references public.projects (workspace_id, id),
  foreign key (workspace_id, task_id) references public.tasks (workspace_id, id),
  check (ends_at is null or starts_at is null or ends_at > starts_at)
);
create index time_entries_member_date_idx on public.time_entries (workspace_id, member_id, entry_date);
create index time_entries_project_date_idx on public.time_entries (project_id, entry_date);

-- Rates that applied to an entry on its date. Written only by triggers. Readable by owner and admin.
create table public.time_entry_money (
  entry_id uuid primary key references public.time_entries (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  billable_rate_cents int not null default 0,
  cost_rate_cents int not null default 0
);

create table public.timers (
  member_id uuid primary key,
  workspace_id uuid not null,
  project_id uuid not null,
  task_id uuid not null,
  note text not null default '',
  started_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  foreign key (workspace_id, member_id) references public.members (workspace_id, id) on delete cascade,
  foreign key (workspace_id, project_id) references public.projects (workspace_id, id) on delete cascade,
  foreign key (workspace_id, task_id) references public.tasks (workspace_id, id) on delete cascade
);

create table public.month_locks (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  month date not null check (month = date_trunc('month', month)::date),
  locked_by uuid references public.members (id) on delete set null,
  locked_at timestamptz not null default now(),
  primary key (workspace_id, month)
);

-- Written only by triggers and server code with the service role.
create table public.audit_log (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  actor_member_id uuid references public.members (id) on delete set null,
  action text not null,
  entity text not null,
  entity_id uuid,
  detail jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index audit_log_workspace_idx on public.audit_log (workspace_id, created_at);

-- Row-level security on every table. Policies are in 0002.
alter table public.workspaces enable row level security;
alter table public.workspace_domains enable row level security;
alter table public.members enable row level security;
alter table public.clients enable row level security;
alter table public.projects enable row level security;
alter table public.project_rates enable row level security;
alter table public.tasks enable row level security;
alter table public.project_tasks enable row level security;
alter table public.project_members enable row level security;
alter table public.project_member_rates enable row level security;
alter table public.member_rates enable row level security;
alter table public.retainer_terms enable row level security;
alter table public.time_entries enable row level security;
alter table public.time_entry_money enable row level security;
alter table public.timers enable row level security;
alter table public.month_locks enable row level security;
alter table public.audit_log enable row level security;

-- Explicit grants. Supabase's default privileges also grant anon and authenticated on new
-- tables, so revoke everything first and grant back only what the policies need.
revoke all on
  public.workspaces, public.workspace_domains, public.members, public.clients, public.projects,
  public.project_rates, public.tasks, public.project_tasks, public.project_members,
  public.project_member_rates, public.member_rates, public.retainer_terms, public.time_entries,
  public.time_entry_money, public.timers, public.month_locks, public.audit_log
from anon, authenticated;

grant select, insert, update, delete on
  public.workspaces, public.workspace_domains, public.members, public.clients, public.projects,
  public.project_rates, public.tasks, public.project_tasks, public.project_members,
  public.project_member_rates, public.member_rates, public.retainer_terms, public.time_entries,
  public.timers, public.month_locks
to authenticated;

grant select on public.time_entry_money, public.audit_log to authenticated;

grant all on
  public.workspaces, public.workspace_domains, public.members, public.clients, public.projects,
  public.project_rates, public.tasks, public.project_tasks, public.project_members,
  public.project_member_rates, public.member_rates, public.retainer_terms, public.time_entries,
  public.time_entry_money, public.timers, public.month_locks, public.audit_log
to service_role;
