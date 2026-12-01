-- Company holidays. One row per workspace and date. Every member reads them; owners and admins
-- add and remove them in Settings. Capacity takes them out on a person's working days through
-- availableMinutesWithHolidays (src/domain/holidays.ts); the reports do not read them yet.

create table public.workspace_holidays (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  holiday_on date not null,
  name text not null check (length(name) between 1 and 120),
  created_at timestamptz not null default now(),
  primary key (workspace_id, holiday_on)
);

alter table public.workspace_holidays enable row level security;

revoke all on public.workspace_holidays from anon, authenticated;
grant select, insert, delete on public.workspace_holidays to authenticated;
grant update (name) on public.workspace_holidays to authenticated;
grant all on public.workspace_holidays to service_role;

create policy workspace_holidays_select on public.workspace_holidays for select to authenticated
  using (app.role_in(workspace_id) is not null);
create policy workspace_holidays_insert on public.workspace_holidays for insert to authenticated
  with check (app.role_in(workspace_id) in ('owner', 'admin'));
create policy workspace_holidays_update on public.workspace_holidays for update to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin'))
  with check (app.role_in(workspace_id) in ('owner', 'admin'));
create policy workspace_holidays_delete on public.workspace_holidays for delete to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin'));

create trigger block_workspace_move before update of workspace_id on public.workspace_holidays
  for each row execute function app.block_workspace_move();
