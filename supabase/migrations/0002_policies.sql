-- Row-level security policies.
-- Helpers live in schema app and run as security definer, so a policy on members can ask
-- about members without recursing into its own policies.

create schema if not exists app;
grant usage on schema app to authenticated, service_role;

-- The caller's role in a workspace, or null when the caller is not an active member.
create function app.role_in(ws uuid) returns public.member_role
  language sql stable security definer set search_path = ''
as $$
  select m.role from public.members m
  where m.workspace_id = ws and m.user_id = auth.uid() and m.archived_at is null
$$;

-- The caller's members.id in a workspace, or null when the caller is not an active member.
create function app.member_in(ws uuid) returns uuid
  language sql stable security definer set search_path = ''
as $$
  select m.id from public.members m
  where m.workspace_id = ws and m.user_id = auth.uid() and m.archived_at is null
$$;

-- True when the caller is an active manager with is_manager on the project.
create function app.manages_project(project uuid) returns boolean
  language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.project_members pm
    join public.members m on m.id = pm.member_id
    where pm.project_id = project and pm.is_manager
      and m.user_id = auth.uid() and m.archived_at is null and m.role = 'manager'
  )
$$;

-- True when the caller may log time to the project: it is open to all, or the caller is assigned.
create function app.can_log_to(project uuid) returns boolean
  language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.projects p
    join public.members m
      on m.workspace_id = p.workspace_id and m.user_id = auth.uid() and m.archived_at is null
    where p.id = project
      and (p.open_to_all or exists (
        select 1 from public.project_members pm
        where pm.project_id = p.id and pm.member_id = m.id
      ))
  )
$$;

revoke execute on all functions in schema app from public;
grant execute on function
  app.role_in(uuid), app.member_in(uuid), app.manages_project(uuid), app.can_log_to(uuid)
to authenticated, service_role;

-- workspaces: members read; owner or admin edits; only an owner deletes. Rows are created by server code.
create policy workspaces_select on public.workspaces for select to authenticated
  using (app.role_in(id) is not null);
create policy workspaces_update on public.workspaces for update to authenticated
  using (app.role_in(id) in ('owner', 'admin'))
  with check (app.role_in(id) in ('owner', 'admin'));
create policy workspaces_delete on public.workspaces for delete to authenticated
  using (app.role_in(id) = 'owner');

-- Tables every member reads and the listed roles write.
do $$
declare
  t text;
begin
  -- owner or admin writes
  foreach t in array array['workspace_domains', 'month_locks'] loop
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

  -- owner, admin or manager writes
  foreach t in array array['clients', 'projects', 'tasks', 'project_tasks', 'project_members'] loop
    execute format('create policy %1$s_select on public.%1$I for select to authenticated
      using (app.role_in(workspace_id) is not null)', t);
    execute format('create policy %1$s_insert on public.%1$I for insert to authenticated
      with check (app.role_in(workspace_id) in (''owner'', ''admin'', ''manager''))', t);
    execute format('create policy %1$s_update on public.%1$I for update to authenticated
      using (app.role_in(workspace_id) in (''owner'', ''admin'', ''manager''))
      with check (app.role_in(workspace_id) in (''owner'', ''admin'', ''manager''))', t);
    execute format('create policy %1$s_delete on public.%1$I for delete to authenticated
      using (app.role_in(workspace_id) in (''owner'', ''admin'', ''manager''))', t);
  end loop;

  -- billable rates and fees: owner, admin or manager reads and writes
  foreach t in array array['project_rates', 'project_member_rates', 'retainer_terms'] loop
    execute format('create policy %1$s_all on public.%1$I for all to authenticated
      using (app.role_in(workspace_id) in (''owner'', ''admin'', ''manager''))
      with check (app.role_in(workspace_id) in (''owner'', ''admin'', ''manager''))', t);
  end loop;
end
$$;

-- members: every member reads; owner or admin writes; an admin cannot touch an owner's row or make an owner.
create policy members_select on public.members for select to authenticated
  using (app.role_in(workspace_id) is not null);
create policy members_insert on public.members for insert to authenticated
  with check (
    app.role_in(workspace_id) = 'owner'
    or (app.role_in(workspace_id) = 'admin' and role <> 'owner')
  );
create policy members_update on public.members for update to authenticated
  using (
    app.role_in(workspace_id) = 'owner'
    or (app.role_in(workspace_id) = 'admin' and role <> 'owner')
  )
  with check (
    app.role_in(workspace_id) = 'owner'
    or (app.role_in(workspace_id) = 'admin' and role <> 'owner')
  );
create policy members_delete on public.members for delete to authenticated
  using (
    app.role_in(workspace_id) = 'owner'
    or (app.role_in(workspace_id) = 'admin' and role <> 'owner')
  );

-- member_rates: cost rows for owner and admin; billable rows also for manager. Owner or admin writes.
create policy member_rates_select on public.member_rates for select to authenticated
  using (
    app.role_in(workspace_id) in ('owner', 'admin')
    or (kind = 'billable' and app.role_in(workspace_id) = 'manager')
  );
create policy member_rates_insert on public.member_rates for insert to authenticated
  with check (app.role_in(workspace_id) in ('owner', 'admin'));
create policy member_rates_update on public.member_rates for update to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin'))
  with check (app.role_in(workspace_id) in ('owner', 'admin'));
create policy member_rates_delete on public.member_rates for delete to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin'));

-- time_entries: own rows; a manager's managed projects; owner and admin all rows.
create policy time_entries_select on public.time_entries for select to authenticated
  using (
    app.role_in(workspace_id) in ('owner', 'admin')
    or member_id = app.member_in(workspace_id)
    or app.manages_project(project_id)
  );
create policy time_entries_insert on public.time_entries for insert to authenticated
  with check (
    app.role_in(workspace_id) in ('owner', 'admin')
    or (member_id = app.member_in(workspace_id) and app.can_log_to(project_id))
    or app.manages_project(project_id)
  );
create policy time_entries_update on public.time_entries for update to authenticated
  using (
    app.role_in(workspace_id) in ('owner', 'admin')
    or member_id = app.member_in(workspace_id)
    or app.manages_project(project_id)
  )
  with check (
    app.role_in(workspace_id) in ('owner', 'admin')
    or (member_id = app.member_in(workspace_id) and app.can_log_to(project_id))
    or app.manages_project(project_id)
  );
create policy time_entries_delete on public.time_entries for delete to authenticated
  using (
    app.role_in(workspace_id) in ('owner', 'admin')
    or member_id = app.member_in(workspace_id)
    or app.manages_project(project_id)
  );

-- timers: each person writes only their own; owner and admin read all.
create policy timers_select on public.timers for select to authenticated
  using (
    app.role_in(workspace_id) in ('owner', 'admin')
    or member_id = app.member_in(workspace_id)
  );
create policy timers_insert on public.timers for insert to authenticated
  with check (member_id = app.member_in(workspace_id) and app.can_log_to(project_id));
create policy timers_update on public.timers for update to authenticated
  using (member_id = app.member_in(workspace_id))
  with check (member_id = app.member_in(workspace_id) and app.can_log_to(project_id));
create policy timers_delete on public.timers for delete to authenticated
  using (member_id = app.member_in(workspace_id));

-- time_entry_money: owner and admin read. No write policies, and no write grants (0001).
create policy time_entry_money_select on public.time_entry_money for select to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin'));

-- audit_log: members read. No write policies, and no write grants (0001).
create policy audit_log_select on public.audit_log for select to authenticated
  using (app.role_in(workspace_id) is not null);
