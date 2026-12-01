-- Parent clients: an agency partner and the brands served through it, or a company and its
-- divisions.
--
-- 1. clients.parent_id points at another client of the same workspace (composite reference). One
--    level deep: a child cannot be a parent and a client with children cannot get a parent
--    (trigger app.check_client_parent); a client cannot be its own parent (check constraint).
--    Deleting a parent leaves its children as top-level clients.
-- 2. Only owners and admins set or change a parent. Managers keep every other client write they
--    had; the trigger refuses their parent changes.
-- 3. public.set_client_active(p_client, p_active, p_children default false) replaces the
--    two-argument version from 0014 and keeps its rules: owner and admin always, a manager only
--    when they manage every project the call changes, a member never; the same timestamp marks
--    everything changed together. With p_children, making a parent inactive also makes its active
--    children inactive with their active projects, and making it active restores the children
--    (and their projects) made inactive with it. It returns {"projects": n, "clients": k}: the
--    projects archived or restored and the child clients changed. The audit row's detail has both.

alter table public.clients
  add column parent_id uuid,
  add constraint clients_parent_not_self check (parent_id is distinct from id),
  add constraint clients_parent_fkey foreign key (workspace_id, parent_id)
    references public.clients (workspace_id, id) on delete set null (parent_id);

create index clients_parent_idx on public.clients (parent_id) where parent_id is not null;

-- before insert or update of parent_id: one level deep, and only owners and admins change it.
-- Security invoker, so current_user is the caller's role.
create function app.check_client_parent() returns trigger
  language plpgsql security invoker set search_path = ''
as $$
begin
  if (tg_op = 'UPDATE' and new.parent_id is not distinct from old.parent_id)
     or (tg_op = 'INSERT' and new.parent_id is null) then
    return new;
  end if;
  if current_user = 'authenticated'
     and coalesce(app.role_in(new.workspace_id) in ('owner', 'admin'), false) is false then
    raise exception 'Only an owner or admin can change a client''s parent.' using errcode = '42501';
  end if;
  if new.parent_id is null then
    return new;
  end if;
  if exists (select 1 from public.clients c where c.id = new.parent_id and c.parent_id is not null) then
    raise exception 'A child client cannot be a parent. Choose a top-level client.' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.clients c where c.parent_id = new.id) then
    raise exception 'This client has child clients, so it cannot have a parent.' using errcode = 'P0001';
  end if;
  return new;
end
$$;

revoke execute on function app.check_client_parent() from public;
grant execute on function app.check_client_parent() to authenticated, service_role;

create trigger clients_check_parent
  before insert or update of parent_id on public.clients
  for each row execute function app.check_client_parent();

----------------------------------------------------------------------------------------------
-- set_client_active with the children
----------------------------------------------------------------------------------------------

drop function public.set_client_active(uuid, boolean);
drop function app.set_client_active(uuid, boolean);

create function app.set_client_active(p_client uuid, p_active boolean, p_children boolean) returns jsonb
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_ws uuid;
  v_archived timestamptz;
  v_role public.member_role;
  v_now timestamptz := now();
  v_children uuid[] := '{}';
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
    return jsonb_build_object('projects', 0, 'clients', 0);
  end if;

  if coalesce(p_children, false) then
    if p_active then
      select coalesce(array_agg(c.id), '{}') into v_children
      from public.clients c
      where c.parent_id = p_client and c.workspace_id = v_ws and c.archived_at = v_archived;
    else
      select coalesce(array_agg(c.id), '{}') into v_children
      from public.clients c
      where c.parent_id = p_client and c.workspace_id = v_ws and c.archived_at is null;
    end if;
  end if;

  if p_active then
    select coalesce(array_agg(p.id), '{}') into v_ids
    from public.projects p
    where p.client_id = any (array_append(v_children, p_client)) and p.workspace_id = v_ws
      and p.archived_at = v_archived;
  else
    select coalesce(array_agg(p.id), '{}') into v_ids
    from public.projects p
    where p.client_id = any (array_append(v_children, p_client)) and p.workspace_id = v_ws
      and p.archived_at is null;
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
  where id = any (array_append(v_children, p_client));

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
    jsonb_build_object('projects', v_count, 'clients', coalesce(array_length(v_children, 1), 0))
  );

  return jsonb_build_object('projects', v_count, 'clients', coalesce(array_length(v_children, 1), 0));
end
$$;

create function public.set_client_active(p_client uuid, p_active boolean, p_children boolean default false) returns jsonb
  language sql volatile security definer set search_path = ''
as $$
  select app.set_client_active(p_client, p_active, p_children)
$$;

revoke execute on function app.set_client_active(uuid, boolean, boolean) from public, anon, authenticated;
revoke execute on function public.set_client_active(uuid, boolean, boolean) from public, anon;
grant execute on function public.set_client_active(uuid, boolean, boolean) to authenticated;
