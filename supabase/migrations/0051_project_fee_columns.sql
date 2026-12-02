-- Project fees and rates at the database, by one rule (src/domain/projects/fees.ts): an owner or
-- admin, or a person whose ROLE is manager and who manages the project (app.can_edit_project). The
-- manager flag on a member-role person gives no money.
--
-- Before this migration (from 0001, 0002 and 0005, not introduced by the project budget work):
--   * projects.budget_cents (a fixed-fee project's total fee, an hourly project's cap) was
--     selectable by every member of the workspace straight from the table;
--   * project_rates and project_member_rates were readable by every manager-role person for every
--     project, managed or not;
--   * public.project_list returned budget_cents to every non-member and a retainer's monthly fee to
--     every caller whose role could read retainer_terms (managers for every retainer).
-- This migration:
--   1. revokes SELECT on projects.budget_cents from the API role (every other column stays
--      selectable); the fee is read through app.project_budget_cents and public.project_fees, which
--      return it only under the rule. Writes keep their column privileges and policies.
--   2. limits SELECT on project_rates and project_member_rates to app.can_edit_project.
--   3. redefines public.project_list with explicit columns (its old "pr.*" would now be refused)
--      and returns budget_cents and the monthly fee only under the rule.
-- member_rates is unchanged: billable rows reach owners, admins and managers (person rates, not a
-- project's fee), cost rows owners only (0012); members read none.

-- 1. projects.budget_cents
revoke select on public.projects from authenticated;
do $$
declare
  cols text;
begin
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into cols
  from information_schema.columns
  where table_schema = 'public' and table_name = 'projects' and column_name <> 'budget_cents';
  execute format('grant select (%s) on public.projects to authenticated', cols);
end
$$;

-- A project's total fee or cap for a caller the rule allows; null for everyone else.
create function app.project_budget_cents(p_project uuid) returns bigint
  language sql stable security definer set search_path = ''
as $$
  select p.budget_cents from public.projects p
  where p.id = p_project and app.can_edit_project(p.workspace_id, p.id)
$$;
revoke execute on function app.project_budget_cents(uuid) from public;
grant execute on function app.project_budget_cents(uuid) to authenticated, service_role;

-- The fees of the projects in p_ws the caller may see (all of them when p_project_ids is null).
create function public.project_fees(p_ws uuid, p_project_ids uuid[] default null)
  returns table (project_id uuid, budget_cents bigint)
  language sql stable security definer set search_path = ''
as $$
  select p.id, p.budget_cents
  from public.projects p
  where p.workspace_id = p_ws
    and (p_project_ids is null or p.id = any (p_project_ids))
    and app.can_edit_project(p.workspace_id, p.id)
  order by p.id
$$;
revoke execute on function public.project_fees(uuid, uuid[]) from public, anon;
grant execute on function public.project_fees(uuid, uuid[]) to authenticated, service_role;

-- 2. Project rates
drop policy project_rates_select on public.project_rates;
create policy project_rates_select on public.project_rates for select to authenticated
  using (app.can_edit_project(workspace_id, project_id));
drop policy project_member_rates_select on public.project_member_rates;
create policy project_member_rates_select on public.project_member_rates for select to authenticated
  using (app.can_edit_project(workspace_id, project_id));

-- 3. The Projects list, as in 0030 except the fee columns and the explicit column list.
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
    select pr.id, pr.workspace_id, pr.client_id, pr.name, pr.type, pr.budget_minutes, pr.starts_on, pr.ends_on,
      pr.open_to_all, pr.archived_at,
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
    t.monthly_minutes,
    -- Fees: owner, admin, and a manager-role person who manages the project (all_entries).
    case when v.all_entries then t.monthly_fee_cents end,
    case when me.role = 'member' then null else v.budget_minutes end,
    case when v.all_entries then app.project_budget_cents(v.id) end,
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
