-- The read API's projects-budget resource (src/server/api/read.ts): a workspace API token has no
-- person signed in, so public.report_project_budgets (0049), which reads the caller's role, returns
-- nothing to it. These functions follow the api_* pattern of 0047: service role only, called with
-- the token's workspace id and no other, fixed columns, and never a cost rate, cost or margin.
--
-- public.api_project_budgets(ws, today): each active fixed-fee and hourly project with its budget,
-- dates, minutes to today, minutes in the last 28 days, first and last entry dates, and by month the
-- minutes, billable minutes, billable cent-minutes and billed amount, in the shape of
-- report_project_budgets with cost_cent_minutes always null. The handler drops the fee fields
-- unless the token has rates:read.
-- public.api_workspace_holidays(ws): the workspace's holidays, for the working-day counts.

create function public.api_project_budgets(p_ws uuid, p_today date)
  returns table (
    project_id uuid,
    project_name text,
    project_type public.project_type,
    client_id uuid,
    client_name text,
    budget_minutes int,
    budget_minutes_source text,
    budget_cents bigint,
    starts_on date,
    ends_on date,
    minutes bigint,
    billable_minutes bigint,
    minutes_last_28 bigint,
    first_entry_on date,
    last_entry_on date,
    months jsonb
  )
  language sql stable security invoker set search_path = ''
as $$
  with proj as (
    select p.id, p.name, p.type, p.client_id, c.name as client_name,
      p.budget_minutes, p.budget_minutes_source, p.budget_cents, p.starts_on, p.ends_on
    from public.projects p
    join public.clients c on c.id = p.client_id
    where p.workspace_id = p_ws and p.type in ('fixed_fee', 'hourly') and p.archived_at is null
  ),
  ent as (
    select e.project_id, app.month_of(e.entry_date) as month, e.entry_date, e.minutes, e.billable,
      coalesce(tm.billable_rate_cents, 0) as rate
    from public.time_entries e
    left join public.time_entry_money tm on tm.entry_id = e.id
    where e.workspace_id = p_ws
      and e.project_id in (select proj.id from proj)
      and e.entry_date <= p_today
  ),
  by_month as (
    select ent.project_id, ent.month,
      sum(ent.minutes)::bigint as minutes,
      coalesce(sum(ent.minutes) filter (where ent.billable), 0)::bigint as billable_minutes,
      coalesce(sum(ent.minutes::bigint * ent.rate) filter (where ent.billable), 0)::bigint as billable_cent_minutes
    from ent
    group by 1, 2
  ),
  billed as (
    select b.project_id, b.month, b.amount_cents
    from public.project_billings b
    where b.workspace_id = p_ws and b.project_id in (select proj.id from proj) and b.month <= p_today
  ),
  months as (
    select coalesce(m.project_id, b.project_id) as project_id,
      jsonb_agg(
        jsonb_build_object(
          'month', coalesce(m.month, b.month),
          'minutes', coalesce(m.minutes, 0),
          'billable_minutes', coalesce(m.billable_minutes, 0),
          'billable_cent_minutes', coalesce(m.billable_cent_minutes, 0),
          'cost_cent_minutes', null,
          'billed_cents', b.amount_cents
        ) order by coalesce(m.month, b.month)
      ) as list
    from by_month m
    full join billed b on b.project_id = m.project_id and b.month = m.month
    group by 1
  ),
  totals as (
    select ent.project_id,
      sum(ent.minutes)::bigint as minutes,
      coalesce(sum(ent.minutes) filter (where ent.billable), 0)::bigint as billable_minutes,
      coalesce(sum(ent.minutes) filter (where ent.entry_date > p_today - 28), 0)::bigint as last_28,
      min(ent.entry_date) as first_on,
      max(ent.entry_date) as last_on
    from ent
    group by 1
  )
  select proj.id, proj.name, proj.type, proj.client_id, proj.client_name,
    proj.budget_minutes, proj.budget_minutes_source, proj.budget_cents, proj.starts_on, proj.ends_on,
    coalesce(t.minutes, 0), coalesce(t.billable_minutes, 0), coalesce(t.last_28, 0), t.first_on, t.last_on,
    coalesce(mo.list, '[]'::jsonb)
  from proj
  left join totals t on t.project_id = proj.id
  left join months mo on mo.project_id = proj.id
  order by lower(proj.client_name), lower(proj.name), proj.id
$$;

create function public.api_workspace_holidays(p_ws uuid)
  returns table (holiday_on date)
  language sql stable security invoker set search_path = ''
as $$
  select h.holiday_on from public.workspace_holidays h where h.workspace_id = p_ws order by h.holiday_on
$$;

revoke execute on function public.api_project_budgets(uuid, date), public.api_workspace_holidays(uuid) from public, anon, authenticated;
grant execute on function public.api_project_budgets(uuid, date), public.api_workspace_holidays(uuid) to service_role;
