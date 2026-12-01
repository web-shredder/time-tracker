-- Teams: groups of people.
--
-- 1. teams: a named group of people with a color (1 to 10, the project palette in tokens.css) and
--    an archived state. team_members: who is on each team; a person can be on several teams.
--    project_teams: the teams assigned to a project.
-- 2. A team never widens what a person reads or writes. Assigning a team to a project gives each
--    team member an ordinary project_members row (never a manager), so the person gets exactly
--    what a directly assigned person gets, through the existing policies.
-- 3. Bookkeeping. project_members.direct says whether the person was added to the project
--    directly. A person's team access to a project is derived, never stored: they are on an
--    active team that is assigned to the project. app.sync_team_access(project, member) makes
--    the row match: it adds a non-direct row when team access exists and no row does, and
--    removes a non-direct row when team access is gone. A direct row is never removed by a team.
--    Triggers call it when a person joins or leaves a team, when a team is assigned to or removed
--    from a project, when a team is archived or restored, and when a row is deleted or loses its
--    direct flag (so deleting a direct row of a person who is also on an assigned team leaves
--    them on the project through the team).
-- 4. Policies: every member reads teams, team members and project teams; owners and admins write
--    teams and team members; project_teams is written by owners, admins and a manager on the
--    projects they manage (app.can_edit_project), like project_members.
-- 5. Notices: workspaces.notice_team_id names a team that also receives contract notices. The
--    recipients stay limited to people who may see the contract (owners, admins, the responsible
--    person and the project's managers), so the team adds its members who manage the project.

----------------------------------------------------------------------------------------------
-- Tables
----------------------------------------------------------------------------------------------

create table public.teams (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  color smallint not null default 1 check (color between 1 and 10),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, id)
);
create unique index teams_name_key on public.teams (workspace_id, lower(name));

create table public.team_members (
  team_id uuid not null,
  member_id uuid not null,
  workspace_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (team_id, member_id),
  foreign key (workspace_id, team_id) references public.teams (workspace_id, id) on delete cascade,
  foreign key (workspace_id, member_id) references public.members (workspace_id, id) on delete cascade
);
create index team_members_member_idx on public.team_members (member_id);

create table public.project_teams (
  project_id uuid not null,
  team_id uuid not null,
  workspace_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (project_id, team_id),
  foreign key (workspace_id, project_id) references public.projects (workspace_id, id) on delete cascade,
  foreign key (workspace_id, team_id) references public.teams (workspace_id, id) on delete cascade
);
create index project_teams_team_idx on public.project_teams (team_id);

alter table public.project_members add column direct boolean not null default true;

alter table public.workspaces
  add column notice_team_id uuid,
  add constraint workspaces_notice_team_fkey foreign key (id, notice_team_id)
    references public.teams (workspace_id, id) on delete set null (notice_team_id);

alter table public.teams enable row level security;
alter table public.team_members enable row level security;
alter table public.project_teams enable row level security;

revoke all on public.teams, public.team_members, public.project_teams from anon, authenticated;
grant select, insert, update, delete on public.teams, public.team_members to authenticated;
grant select, insert, delete on public.project_teams to authenticated;
grant all on public.teams, public.team_members, public.project_teams to service_role;

----------------------------------------------------------------------------------------------
-- Policies
----------------------------------------------------------------------------------------------

do $$
declare
  t text;
begin
  foreach t in array array['teams', 'team_members'] loop
    execute format('create policy %1$s_select on public.%1$I for select to authenticated
      using (app.role_in(workspace_id) is not null)', t);
    execute format('create policy %1$s_insert on public.%1$I for insert to authenticated
      with check (app.role_in(workspace_id) in (''owner'', ''admin''))', t);
    execute format('create policy %1$s_update on public.%1$I for update to authenticated
      using (app.role_in(workspace_id) in (''owner'', ''admin''))
      with check (app.role_in(workspace_id) in (''owner'', ''admin''))', t);
    execute format('create policy %1$s_delete on public.%1$I for delete to authenticated
      using (app.role_in(workspace_id) in (''owner'', ''admin''))', t);
  end loop;
end
$$;

create policy project_teams_select on public.project_teams for select to authenticated
  using (app.role_in(workspace_id) is not null);
create policy project_teams_insert on public.project_teams for insert to authenticated
  with check (app.can_edit_project(workspace_id, project_id));
create policy project_teams_delete on public.project_teams for delete to authenticated
  using (app.can_edit_project(workspace_id, project_id));

create trigger block_workspace_move before update of workspace_id on public.teams
  for each row execute function app.block_workspace_move();
create trigger block_workspace_move before update of workspace_id on public.team_members
  for each row execute function app.block_workspace_move();
create trigger block_workspace_move before update of workspace_id on public.project_teams
  for each row execute function app.block_workspace_move();

----------------------------------------------------------------------------------------------
-- Bookkeeping
----------------------------------------------------------------------------------------------

-- True when the person is on an active team assigned to the project.
create function app.has_team_access(p_project uuid, p_member uuid) returns boolean
  language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.project_teams pt
    join public.teams t on t.id = pt.team_id and t.archived_at is null
    join public.team_members tm on tm.team_id = pt.team_id and tm.member_id = p_member
    where pt.project_id = p_project
  )
$$;

-- Makes the person's project_members row match their team access. A direct row is left alone.
create function app.sync_team_access(p_project uuid, p_member uuid) returns void
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_ws uuid;
begin
  if app.has_team_access(p_project, p_member) then
    select p.workspace_id into v_ws
    from public.projects p
    join public.members m on m.workspace_id = p.workspace_id and m.id = p_member
    where p.id = p_project;
    if v_ws is not null then
      insert into public.project_members (project_id, member_id, workspace_id, is_manager, direct)
      values (p_project, p_member, v_ws, false, false)
      on conflict (project_id, member_id) do nothing;
    end if;
  else
    delete from public.project_members pm
    where pm.project_id = p_project and pm.member_id = p_member and not pm.direct;
  end if;
end
$$;

-- after insert or delete on team_members: the person joins or leaves the team's projects.
create function app.team_members_sync() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  r record;
  v_row public.team_members := case when tg_op = 'DELETE' then old else new end;
begin
  for r in select pt.project_id from public.project_teams pt where pt.team_id = v_row.team_id loop
    perform app.sync_team_access(r.project_id, v_row.member_id);
  end loop;
  return null;
end
$$;

-- after insert or delete on project_teams: the team's people join or leave the project.
create function app.project_teams_sync() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  r record;
  v_row public.project_teams := case when tg_op = 'DELETE' then old else new end;
begin
  for r in select tm.member_id from public.team_members tm where tm.team_id = v_row.team_id loop
    perform app.sync_team_access(v_row.project_id, r.member_id);
  end loop;
  return null;
end
$$;

-- after update of archived_at on teams: archiving takes away the access the team gave, restoring
-- gives it back.
create function app.teams_archive_sync() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  r record;
begin
  if (old.archived_at is null) = (new.archived_at is null) then
    return null;
  end if;
  for r in
    select pt.project_id, tm.member_id
    from public.project_teams pt
    join public.team_members tm on tm.team_id = pt.team_id
    where pt.team_id = new.id
  loop
    perform app.sync_team_access(r.project_id, r.member_id);
  end loop;
  return null;
end
$$;

-- after delete, or update of direct, on project_members: a person still on an assigned team keeps
-- the project through the team; a row that is no longer direct goes when no team gives access.
create function app.project_members_team_sync() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.direct then
      perform app.sync_team_access(old.project_id, old.member_id);
    end if;
  elsif old.direct and not new.direct then
    perform app.sync_team_access(new.project_id, new.member_id);
  end if;
  return null;
end
$$;

revoke execute on function
  app.has_team_access(uuid, uuid), app.sync_team_access(uuid, uuid), app.team_members_sync(),
  app.project_teams_sync(), app.teams_archive_sync(), app.project_members_team_sync()
from public;
grant execute on function app.has_team_access(uuid, uuid) to authenticated, service_role;

create trigger team_members_sync after insert or delete on public.team_members
  for each row execute function app.team_members_sync();
create trigger project_teams_sync after insert or delete on public.project_teams
  for each row execute function app.project_teams_sync();
create trigger teams_archive_sync after update of archived_at on public.teams
  for each row execute function app.teams_archive_sync();
create trigger project_members_team_sync after delete or update of direct on public.project_members
  for each row execute function app.project_members_team_sync();

----------------------------------------------------------------------------------------------
-- Notices to a team
----------------------------------------------------------------------------------------------

-- The people who receive a contract's notices: the workspace's active owners and admins, the
-- contract's responsible person when active, and the active managers who manage the project when
-- the workspace's notice_managers is on or they are on the workspace's notice team. A team
-- recipient list is intersected with who may see the contract, so it never adds anyone else.
create or replace function app.notice_recipients(p_contract uuid) returns setof uuid
  language sql stable security definer set search_path = ''
as $$
  select m.id
  from public.project_contracts c
  join public.workspaces w on w.id = c.workspace_id
  join public.members m on m.workspace_id = c.workspace_id and m.archived_at is null
  where c.id = p_contract
    and (
      m.role in ('owner', 'admin')
      or m.id = c.owner_member_id
      or (
        m.role = 'manager'
        and exists (
          select 1 from public.project_members pm
          where pm.project_id = c.project_id and pm.member_id = m.id and pm.is_manager
        )
        and (
          w.notice_managers
          or exists (
            select 1 from public.team_members tm
            join public.teams t on t.id = tm.team_id and t.archived_at is null
            where tm.team_id = w.notice_team_id and tm.member_id = m.id
          )
        )
      )
    )
$$;
