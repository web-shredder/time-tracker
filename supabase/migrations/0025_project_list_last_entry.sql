-- The Projects list's "Last entry" is the latest entry on or before the day the list is read
-- (p_month is that day), so time logged ahead, such as planned time off, does not show as the last
-- entry. Everything else in public.project_list (migration 0024) is unchanged.

create or replace function public.project_list(p_ws uuid, p_month date)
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
  people jsonb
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
  )
  select v.id, v.client_id, v.name, v.type, v.archived_at is not null, v.open_to_all,
    v.is_assigned, v.all_entries,
    coalesce(mo.total, 0), coalesce(mo.mine, 0),
    t.monthly_minutes, t.monthly_fee_cents,
    case when me.role = 'member' then null else v.budget_minutes end,
    case when me.role = 'member' then null else v.budget_cents end,
    v.starts_on, v.ends_on,
    le.entry_date,
    coalesce(pe.n, 0), coalesce(pe.list, '[]'::jsonb)
  from visible v
  cross join me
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

