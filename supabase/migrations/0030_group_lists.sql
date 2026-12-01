-- The list query and the one-step create with groups.
--
-- 1. public.project_list (0024, 0025) also returns each project's group ids (in group order),
--    team ids (by name) and its client's parent id, in the same single query. The return type
--    changes, so the function is dropped and created again; everything else is as in 0025.
-- 2. public.create_project_with_client (0024) also takes "teams" and "groups", arrays of ids, and
--    attaches them in the same transaction. A team must be active and a group must belong to the
--    workspace and not be archived; otherwise nothing is written. Team members join as ordinary
--    project members through the team (0026), never as managers.

drop function public.project_list(uuid, date);

create function public.project_list(p_ws uuid, p_month date)
returns table (
  id uuid,
  client_id uuid,
  name text,
  type public.project_type,
  archived boolean,
  open_to_all boolean,
  assigned boolean,
  sees_all boolean,
  month_minutes bigint,
  my_month_minutes bigint,
  allotted_minutes integer,
  monthly_fee_cents bigint,
  budget_minutes integer,
  budget_cents bigint,
  starts_on date,
  ends_on date,
  last_entry_on date,
  people_count integer,
  people jsonb,
  group_ids uuid[],
  team_ids uuid[],
  client_parent_id uuid
)
  language sql stable security invoker set search_path = ''
as $$
  with me as (
    select app.role_in(p_ws) as role, app.member_in(p_ws) as id,
      date_trunc('month', p_month)::date as m_from,
      (date_trunc('month', p_month) + interval '1 month')::date as m_to
  ),
  listed as (
    select pr.*,
      exists (select 1 from public.project_members pm where pm.project_id = pr.id and pm.member_id = me.id) as is_assigned,
      (me.role in ('owner', 'admin') or (me.role = 'manager' and app.manages_project(pr.id))) as all_entries
    from public.projects pr, me
    where pr.workspace_id = p_ws and me.role is not null
  ),
  visible as (
    select l.* from listed l, me
    where me.role <> 'member' or l.is_assigned or l.open_to_all
  ),
  month_sums as (
    select te.project_id,
      sum(te.minutes)::bigint as total,
      coalesce(sum(te.minutes) filter (where te.member_id = me.id), 0)::bigint as mine
    from public.time_entries te, me
    where te.workspace_id = p_ws and te.entry_date >= me.m_from and te.entry_date < me.m_to
    group by te.project_id
  ),
  terms as (
    -- The terms in effect this month: the latest row starting on or before it, else the first row.
    select distinct on (rt.project_id) rt.project_id, rt.monthly_minutes, rt.monthly_fee_cents
    from public.retainer_terms rt, me
    where rt.workspace_id = p_ws
    order by rt.project_id, (rt.effective_from <= me.m_from) desc,
      case when rt.effective_from <= me.m_from then rt.effective_from end desc nulls last,
      rt.effective_from
  ),
  group_links as (
    select l.project_id, array_agg(l.group_id order by g.sort_order, lower(g.name)) as ids
    from public.project_group_links l
    join public.project_groups g on g.id = l.group_id
    where l.workspace_id = p_ws
    group by l.project_id
  ),
  project_team_ids as (
    select x.project_id, array_agg(x.team_id order by lower(t.name)) as ids
    from public.project_teams x
    join public.teams t on t.id = x.team_id
    where x.workspace_id = p_ws
    group by x.project_id
  )
  select v.id, v.client_id, v.name, v.type, v.archived_at is not null, v.open_to_all,
    v.is_assigned, v.all_entries,
    coalesce(mo.total, 0), coalesce(mo.mine, 0),
    t.monthly_minutes, t.monthly_fee_cents,
    case when me.role = 'member' then null else v.budget_minutes end,
    case when me.role = 'member' then null else v.budget_cents end,
    v.starts_on, v.ends_on,
    le.entry_date,
    coalesce(pe.n, 0), coalesce(pe.list, '[]'::jsonb),
    coalesce(gl.ids, '{}'), coalesce(pt.ids, '{}'), c.parent_id
  from visible v
  cross join me
  join public.clients c on c.id = v.client_id
  left join group_links gl on gl.project_id = v.id
  left join project_team_ids pt on pt.project_id = v.id
  left join month_sums mo on mo.project_id = v.id
  left join terms t on t.project_id = v.id
  left join lateral (
    select te.entry_date from public.time_entries te
    where te.project_id = v.id and (v.all_entries or te.member_id = me.id) and te.entry_date <= p_month
    order by te.entry_date desc
    limit 1
  ) le on true
  left join lateral (
    select count(*)::integer as n,
      coalesce(jsonb_agg(x.j order by x.ord) filter (where x.ord <= 4), '[]'::jsonb) as list
    from (
      select jsonb_build_object('id', m.id, 'name', coalesce(nullif(m.name, ''), m.email::text), 'avatarUrl', m.avatar_url) as j,
        row_number() over (order by pm.is_manager desc, coalesce(nullif(m.name, ''), m.email::text)) as ord
      from public.project_members pm
      join public.members m on m.id = pm.member_id
      where pm.project_id = v.id and m.archived_at is null
    ) x
  ) pe on true
$$;

revoke execute on function public.project_list(uuid, date) from public, anon;
grant execute on function public.project_list(uuid, date) to authenticated;

create or replace function public.create_project_with_client(p_ws uuid, p jsonb) returns jsonb
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_role public.member_role;
  v_client uuid;
  v_client_created boolean := false;
  v_client_name text;
  v_project uuid;
  v_type public.project_type;
  v_name text;
  v_item jsonb;
  v_member uuid;
  v_task uuid;
  v_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  v_role := app.role_in(p_ws);
  if v_role is null or v_role = 'member' then
    raise exception 'You do not have permission to change this.' using errcode = '42501';
  end if;
  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'The project could not be read. Try again.' using errcode = 'P0001';
  end if;
  -- No cost rate is set here, from any role: cost comes from salaries and is set on the Team screen by an owner.
  if p::text ~ '"cost[a-z_]*"\s*:' then
    if v_role = 'owner' then
      raise exception 'Set cost rates on the Team screen.' using errcode = 'P0001';
    end if;
    raise exception 'Only an owner can set cost rates.' using errcode = '42501';
  end if;

  -- The client: an existing active client of the workspace, or a new one.
  if p ? 'client_id' and jsonb_typeof(p -> 'client_id') = 'string' then
    select c.id, c.name into v_client, v_client_name
    from public.clients c
    where c.id = (p ->> 'client_id')::uuid and c.workspace_id = p_ws and c.archived_at is null;
    if v_client is null then
      raise exception 'Choose an active client.' using errcode = 'P0001';
    end if;
  elsif jsonb_typeof(p -> 'client') = 'object' then
    v_client_name := regexp_replace(btrim(coalesce(p -> 'client' ->> 'name', '')), '\s+', ' ', 'g');
    if v_client_name = '' then
      raise exception 'Enter a client name.' using errcode = 'P0001';
    end if;
    if char_length(v_client_name) > 200 then
      raise exception 'Keep the client name under 200 characters.' using errcode = 'P0001';
    end if;
    if exists (select 1 from public.clients c where c.workspace_id = p_ws and lower(c.name) = lower(v_client_name)) then
      raise exception 'A client named % already exists. Choose it from the list.', v_client_name using errcode = 'P0001';
    end if;
    insert into public.clients (workspace_id, name, website_domain)
    values (p_ws, v_client_name, nullif(btrim(coalesce(p -> 'client' ->> 'website_domain', '')), ''))
    returning id into v_client;
    v_client_created := true;
  else
    raise exception 'Choose a client.' using errcode = 'P0001';
  end if;

  -- The project.
  v_name := regexp_replace(btrim(coalesce(p -> 'project' ->> 'name', '')), '\s+', ' ', 'g');
  if v_name = '' then
    raise exception 'Enter a project name.' using errcode = 'P0001';
  end if;
  if char_length(v_name) > 200 then
    raise exception 'Keep the project name under 200 characters.' using errcode = 'P0001';
  end if;
  begin
    v_type := (p -> 'project' ->> 'type')::public.project_type;
  exception when others then
    v_type := null;
  end;
  if v_type is null then
    raise exception 'Choose a project type.' using errcode = 'P0001';
  end if;

  insert into public.projects (workspace_id, client_id, name, type, open_to_all, budget_minutes, budget_cents, starts_on, ends_on)
  values (
    p_ws, v_client, v_name, v_type,
    coalesce((p -> 'project' ->> 'open_to_all')::boolean, false),
    (p -> 'project' ->> 'budget_minutes')::integer,
    (p -> 'project' ->> 'budget_cents')::bigint,
    (p -> 'project' ->> 'starts_on')::date,
    (p -> 'project' ->> 'ends_on')::date
  )
  returning id into v_project;
  -- A manager is now this project's manager (trigger app.add_creating_manager).

  if v_type = 'retainer' then
    if coalesce(jsonb_typeof(p -> 'terms'), '') <> 'object'
      or (p -> 'terms' ->> 'effective_from') is null or (p -> 'terms' ->> 'monthly_minutes') is null then
      raise exception 'Enter the retainer''s monthly hours and start month.' using errcode = 'P0001';
    end if;
    insert into public.retainer_terms (workspace_id, project_id, effective_from, monthly_minutes, monthly_fee_cents, rollover_months)
    values (
      p_ws, v_project,
      date_trunc('month', (p -> 'terms' ->> 'effective_from')::date)::date,
      (p -> 'terms' ->> 'monthly_minutes')::integer,
      (p -> 'terms' ->> 'monthly_fee_cents')::bigint,
      coalesce((p -> 'terms' ->> 'rollover_months')::smallint, 0)
    );
  elsif jsonb_typeof(p -> 'terms') = 'object' then
    raise exception 'Only a retainer has terms.' using errcode = 'P0001';
  end if;

  if jsonb_typeof(p -> 'project_rate_cents') = 'number' then
    if v_type in ('internal', 'time_off') then
      raise exception 'Internal and time off projects have no rate.' using errcode = 'P0001';
    end if;
    insert into public.project_rates (project_id, workspace_id, rate_cents)
    values (v_project, p_ws, (p ->> 'project_rate_cents')::integer);
  end if;

  -- People. Only an owner or admin marks someone as a manager.
  for v_item in select * from jsonb_array_elements(coalesce(p -> 'people', '[]'::jsonb)) loop
    v_member := (v_item ->> 'member_id')::uuid;
    if not exists (select 1 from public.members m where m.id = v_member and m.workspace_id = p_ws and m.archived_at is null) then
      raise exception 'Choose people from this workspace.' using errcode = 'P0001';
    end if;
    if coalesce((v_item ->> 'is_manager')::boolean, false) and v_role not in ('owner', 'admin') then
      raise exception 'Only an owner or admin can change who manages a project.' using errcode = '42501';
    end if;
    insert into public.project_members (project_id, member_id, workspace_id, is_manager)
    values (v_project, v_member, p_ws, coalesce((v_item ->> 'is_manager')::boolean, false))
    on conflict (project_id, member_id) do nothing;
  end loop;

  -- Tasks: the list the server chose (the standard list for the project's kind, or a customized one).
  for v_item in select * from jsonb_array_elements(coalesce(p -> 'tasks', '[]'::jsonb)) loop
    v_task := (v_item ->> 'task_id')::uuid;
    if not exists (select 1 from public.tasks t where t.id = v_task and t.workspace_id = p_ws and t.archived_at is null) then
      raise exception 'Choose tasks from this workspace.' using errcode = 'P0001';
    end if;
    insert into public.project_tasks (project_id, task_id, workspace_id, billable)
    values (v_project, v_task, p_ws, coalesce((v_item ->> 'billable')::boolean, true))
    on conflict (project_id, task_id) do nothing;
  end loop;

  -- Teams: each active team's people join the project through it (trigger app.project_teams_sync).
  for v_item in select * from jsonb_array_elements(coalesce(p -> 'teams', '[]'::jsonb)) loop
    v_id := (v_item #>> '{}')::uuid;
    if not exists (select 1 from public.teams t where t.id = v_id and t.workspace_id = p_ws and t.archived_at is null) then
      raise exception 'Choose an active team from this workspace.' using errcode = 'P0001';
    end if;
    insert into public.project_teams (project_id, team_id, workspace_id)
    values (v_project, v_id, p_ws)
    on conflict (project_id, team_id) do nothing;
  end loop;

  -- Project groups.
  for v_item in select * from jsonb_array_elements(coalesce(p -> 'groups', '[]'::jsonb)) loop
    v_id := (v_item #>> '{}')::uuid;
    if not exists (select 1 from public.project_groups g where g.id = v_id and g.workspace_id = p_ws and g.archived_at is null) then
      raise exception 'Choose a project group from this workspace.' using errcode = 'P0001';
    end if;
    insert into public.project_group_links (project_id, group_id, workspace_id)
    values (v_project, v_id, p_ws)
    on conflict (project_id, group_id) do nothing;
  end loop;

  if jsonb_typeof(p -> 'contract') = 'object' then
    if v_type in ('internal', 'time_off') then
      raise exception 'Only a billable project has a contract.' using errcode = 'P0001';
    end if;
    insert into public.project_contracts (workspace_id, project_id, starts_on, ends_on, renewal, renewal_term_months, notice_days)
    values (
      p_ws, v_project,
      (p -> 'contract' ->> 'starts_on')::date,
      (p -> 'contract' ->> 'ends_on')::date,
      coalesce(p -> 'contract' ->> 'renewal', 'manual')::public.contract_renewal,
      (p -> 'contract' ->> 'renewal_term_months')::smallint,
      coalesce((p -> 'contract' ->> 'notice_days')::smallint, 30)
    );
  end if;

  insert into public.audit_log (workspace_id, actor_member_id, action, entity, entity_id, detail)
  values (p_ws, app.member_in(p_ws), 'project_created', 'projects', v_project,
    jsonb_build_object('client_created', v_client_created, 'client_id', v_client));

  return jsonb_build_object('project_id', v_project, 'client_id', v_client, 'client_created', v_client_created, 'client_name', v_client_name);
end
$$;
