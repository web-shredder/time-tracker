-- Amounts billed per project per month: what the workspace billed a client for a project in a
-- month, one row per project and month. The reports' fee for a project month comes from one
-- pure function (projectMonthFee in src/domain/reports/revenue.ts): the billed amount when a row
-- exists; else a retainer's monthly fee from its terms; else, on an hourly project, the billable
-- amount at rate; a fixed-fee project with no row adds no fee. The report functions return their
-- usual sums and the loaders read these rows beside them.
--
-- Read: owner, admin, and a manager of the project. Write: owner and admin. A locked month does
-- not stop a billing row: billing is not a time entry.

create table public.project_billings (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  project_id uuid not null,
  -- The first day of the month.
  month date not null check (extract(day from month) = 1),
  amount_cents bigint not null check (amount_cents between 0 and 100000000000),
  note text not null default '' check (length(note) <= 500),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (project_id, month),
  foreign key (workspace_id, project_id) references public.projects (workspace_id, id) on delete cascade,
  foreign key (workspace_id, created_by) references public.members (workspace_id, id) on delete set null (created_by)
);
create index project_billings_workspace_month_idx on public.project_billings (workspace_id, month);

create function app.touch_project_billing() returns trigger
  language plpgsql set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end
$$;

revoke execute on function app.touch_project_billing() from public;

create trigger project_billings_touch
  before update on public.project_billings
  for each row execute function app.touch_project_billing();

create trigger block_workspace_move before update of workspace_id on public.project_billings
  for each row execute function app.block_workspace_move();

alter table public.project_billings enable row level security;

revoke all on public.project_billings from anon, authenticated;
grant select, insert, delete on public.project_billings to authenticated;
grant update (amount_cents, note, updated_at) on public.project_billings to authenticated;
grant all on public.project_billings to service_role;

create policy project_billings_select on public.project_billings for select to authenticated
  using (
    app.role_in(workspace_id) in ('owner', 'admin')
    or (app.role_in(workspace_id) = 'manager' and app.manages_project(project_id))
  );
create policy project_billings_insert on public.project_billings for insert to authenticated
  with check (
    app.role_in(workspace_id) in ('owner', 'admin')
    and (created_by is null or created_by = app.member_in(workspace_id))
  );
create policy project_billings_update on public.project_billings for update to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin'))
  with check (app.role_in(workspace_id) in ('owner', 'admin'));
create policy project_billings_delete on public.project_billings for delete to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin'));
