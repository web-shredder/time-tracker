-- Making a client inactive archives its active projects; making it active restores them.
--
-- 1. public.set_client_active(p_client, p_active) changes the client and its projects in one
--    transaction. Inactive: the client and every active project of the client get the same
--    archived_at, so the cascaded set can be found later. Active: the client and exactly the
--    projects whose archived_at equals the client's are restored; projects archived on their own
--    stay archived. Owner and admin may always call it; a manager only when they manage every
--    project it would change (app.manages_project); a member never. Returns the number of
--    projects archived or restored, and writes an audit_log row (client_inactive or
--    client_active, detail {"projects": n}). Calling it for the state the client is already in
--    changes nothing and returns 0.
-- 2. A new entry dated today or later (workspace time zone) on an archived project is refused
--    with 'project_archived', as is moving an entry onto one. A timer's entry (source 'timer') is
--    allowed, so a timer running when its project was archived can still stop and be logged. The
--    Harvest import (app.importing = 'on') is allowed. Past-dated entries and edits that keep the
--    project are unchanged, and past entries stay in reports.

create function app.set_client_active(p_client uuid, p_active boolean) returns integer
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_ws uuid;
  v_archived timestamptz;
  v_role public.member_role;
  v_now timestamptz := now();
  v_ids uuid[];
  v_count integer;
begin
  if auth.uid() is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;

  select c.workspace_id, c.archived_at into v_ws, v_archived
  from public.clients c where c.id = p_client
  for update;

  v_role := case when v_ws is null then null else app.role_in(v_ws) end;
  if v_role is null or v_role = 'member' then
    raise exception 'You do not have permission to change this.' using errcode = '42501';
  end if;

  -- Already in the asked-for state: change nothing, so the cascade timestamp is kept.
  if (p_active and v_archived is null) or (not p_active and v_archived is not null) then
    return 0;
  end if;

  if p_active then
    select coalesce(array_agg(p.id), '{}') into v_ids
    from public.projects p
    where p.client_id = p_client and p.workspace_id = v_ws and p.archived_at = v_archived;
  else
    select coalesce(array_agg(p.id), '{}') into v_ids
    from public.projects p
    where p.client_id = p_client and p.workspace_id = v_ws and p.archived_at is null;
  end if;

  if v_role = 'manager' and exists (select 1 from unnest(v_ids) as t(id) where not app.manages_project(t.id)) then
    if p_active then
      raise exception 'You can make this client active only when you manage all of the projects archived with it.'
        using errcode = 'P0001';
    end if;
    raise exception 'You can make this client inactive only when you manage all of its active projects.'
      using errcode = 'P0001';
  end if;

  update public.clients set archived_at = case when p_active then null else v_now end
  where id = p_client;

  update public.projects set archived_at = case when p_active then null else v_now end
  where id = any (v_ids);
  get diagnostics v_count = row_count;

  insert into public.audit_log (workspace_id, actor_member_id, action, entity, entity_id, detail)
  values (
    v_ws,
    app.member_in(v_ws),
    case when p_active then 'client_active' else 'client_inactive' end,
    'clients',
    p_client,
    jsonb_build_object('projects', v_count)
  );

  return v_count;
end
$$;

create function public.set_client_active(p_client uuid, p_active boolean) returns integer
  language sql volatile security definer set search_path = ''
as $$
  select app.set_client_active(p_client, p_active)
$$;

revoke execute on function app.set_client_active(uuid, boolean) from public, anon, authenticated;
revoke execute on function public.set_client_active(uuid, boolean) from public, anon;
grant execute on function public.set_client_active(uuid, boolean) to authenticated;

-- before insert or update on time_entries: refuse new time today or later on an archived project.
create function app.block_archived_project_entry() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  v_archived timestamptz;
  v_tz text;
begin
  if tg_op = 'UPDATE' and new.project_id is not distinct from old.project_id then
    return new;
  end if;
  if new.source = 'timer' or coalesce(current_setting('app.importing', true), '') = 'on' then
    return new;
  end if;

  select p.archived_at, w.timezone into v_archived, v_tz
  from public.projects p
  join public.workspaces w on w.id = p.workspace_id
  where p.id = new.project_id;

  if v_archived is not null and new.entry_date >= (now() at time zone v_tz)::date then
    raise exception using
      message = 'project_archived',
      detail = 'This project is archived. Choose another project.',
      errcode = 'P0001';
  end if;
  return new;
end
$$;

revoke execute on function app.block_archived_project_entry() from public;

create trigger time_entries_block_archived_project
  before insert or update on public.time_entries
  for each row execute function app.block_archived_project_entry();
