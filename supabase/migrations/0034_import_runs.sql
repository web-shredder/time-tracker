-- Progress of a Harvest import started from the import screen.
--
-- The import runs in one transaction, so its own writes are not visible to anyone else until it
-- commits. The server action writes this row through a second database connection after each
-- phase, and the import screen polls GET /api/w/[slug]/import-runs/[id] to show the phase and
-- its counts. Owners read their workspace's rows; only the server (table owner) writes them.

create table public.import_runs (
  id uuid primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  member_id uuid references public.members (id) on delete set null,
  dry_run boolean not null,
  status text not null default 'running' check (status in ('running', 'finished', 'failed')),
  -- 'read' while Harvest lists load, 'write' while tables are written.
  phase_kind text check (phase_kind in ('read', 'write')),
  phase text check (length(phase) <= 60),
  step smallint not null default 0,
  steps smallint not null default 0,
  -- Harvest records read in a read phase; inserted, updated and skipped rows in a write phase.
  records integer,
  inserted integer,
  updated integer,
  skipped integer,
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz
);
create index import_runs_workspace_idx on public.import_runs (workspace_id, started_at desc);

alter table public.import_runs enable row level security;
revoke all on public.import_runs from anon, authenticated;
grant select on public.import_runs to authenticated;
grant all on public.import_runs to service_role;

create policy import_runs_select on public.import_runs for select to authenticated
  using (app.role_in(workspace_id) = 'owner');

create trigger block_workspace_move before update of workspace_id on public.import_runs
  for each row execute function app.block_workspace_move();
