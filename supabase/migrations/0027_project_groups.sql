-- Project groups: labels for projects beyond their client, such as a service line.
--
-- 1. project_groups: a named group with a color (1 to 10, the project palette in tokens.css), an
--    order and an archived state. project_group_links: the groups of each project; a project can
--    have several.
-- 2. Groups add structure and filters only. They never change who reads or writes a project, its
--    rates or its entries: every policy on those tables is unchanged.
-- 3. Policies: every member reads groups and links (every member already reads every project);
--    owners and admins write groups; links are written by owners, admins and a manager on the
--    projects they manage (app.can_edit_project).

create table public.project_groups (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  color smallint not null default 1 check (color between 1 and 10),
  sort_order int not null default 0,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, id)
);
create unique index project_groups_name_key on public.project_groups (workspace_id, lower(name));

create table public.project_group_links (
  project_id uuid not null,
  group_id uuid not null,
  workspace_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (project_id, group_id),
  foreign key (workspace_id, project_id) references public.projects (workspace_id, id) on delete cascade,
  foreign key (workspace_id, group_id) references public.project_groups (workspace_id, id) on delete cascade
);
create index project_group_links_group_idx on public.project_group_links (group_id);

alter table public.project_groups enable row level security;
alter table public.project_group_links enable row level security;

revoke all on public.project_groups, public.project_group_links from anon, authenticated;
grant select, insert, update, delete on public.project_groups to authenticated;
grant select, insert, delete on public.project_group_links to authenticated;
grant all on public.project_groups, public.project_group_links to service_role;

create policy project_groups_select on public.project_groups for select to authenticated
  using (app.role_in(workspace_id) is not null);
create policy project_groups_insert on public.project_groups for insert to authenticated
  with check (app.role_in(workspace_id) in ('owner', 'admin'));
create policy project_groups_update on public.project_groups for update to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin'))
  with check (app.role_in(workspace_id) in ('owner', 'admin'));
create policy project_groups_delete on public.project_groups for delete to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin'));

create policy project_group_links_select on public.project_group_links for select to authenticated
  using (app.role_in(workspace_id) is not null);
create policy project_group_links_insert on public.project_group_links for insert to authenticated
  with check (app.can_edit_project(workspace_id, project_id));
create policy project_group_links_delete on public.project_group_links for delete to authenticated
  using (app.can_edit_project(workspace_id, project_id));

create trigger block_workspace_move before update of workspace_id on public.project_groups
  for each row execute function app.block_workspace_move();
create trigger block_workspace_move before update of workspace_id on public.project_group_links
  for each row execute function app.block_workspace_move();
