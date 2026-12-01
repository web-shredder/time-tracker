-- Reports: Retainers, Time, Capacity and Efficiency.
--
-- Each public report function is security invoker, so row-level security on time_entries,
-- retainer_terms and time_entry_money decides what the caller sees. Each one reads the caller's
-- role once with app.role_in(ws) and returns no rows to a person who is not an active member.
-- The functions return raw sums; the formulas (rollover, projection, status, rates, margin,
-- utilization) are pure TypeScript functions in src/domain/reports.
--
-- Money is returned as cent-minutes: the sum of minutes x hourly rate in cents. Dividing by 60
-- and rounding happens once, at the end, in TypeScript.
--
-- Money by role:
--   owner, admin  billable rates, fees, cost rates (time_entry_money and retainer_terms by policy)
--   manager       billable rates (through app.manager_billable_rates) and fees; cost is null
--   member        no money: every money column is null
--
-- Every date is a plain date; months are calendar months, written as their first day.

----------------------------------------------------------------------------------------------
-- Indexes
----------------------------------------------------------------------------------------------

-- Every report reads one workspace's entries over a date range, across all people and projects.
-- The existing indexes lead with member_id (workspace_id, member_id, entry_date) or project_id
-- (project_id, entry_date), so a range over all people would scan the whole workspace. The
-- included columns are the ones the reports and the time_entries policies read, so the range
-- scan can answer from the index alone when the visibility map allows it.
create index if not exists time_entries_workspace_date_idx
  on public.time_entries (workspace_id, entry_date)
  include (member_id, project_id, task_id, minutes, billable);

-- Retainer usage per month and budget use per project read entries by project_id; they use the
-- existing time_entries_project_date_idx (project_id, entry_date). retainer_terms lookups use
-- the unique (project_id, effective_from) index from 0001.

----------------------------------------------------------------------------------------------
-- Helpers in schema app (not exposed by PostgREST)
----------------------------------------------------------------------------------------------

-- First day of the month that contains d.
create function app.month_of(d date) returns date
  language sql immutable set search_path = ''
as $$
  select d - (extract(day from d)::int - 1)
$$;

-- First day of the week that contains d, for a week starting on week_starts_on (0 Sunday, 1 Monday).
create function app.week_of(d date, week_starts_on int) returns date
  language sql immutable set search_path = ''
as $$
  select d - ((extract(dow from d)::int - week_starts_on + 7) % 7)
$$;

-- Billable rates of a workspace's entries for a manager. time_entry_money is readable by owner
-- and admin only, because it also holds cost rates, so this definer function hands a manager the
-- billable column alone. It returns rows only when the caller is a manager of ws; owner and
-- admin read time_entry_money directly. It covers the same entries the time_entries policy shows
-- a manager: their own, and every entry on a project they manage.
create function app.manager_billable_rates(ws uuid, from_date date, to_date date)
  returns table (entry_id uuid, billable_rate_cents int)
  language sql stable security definer set search_path = ''
as $$
  select m.entry_id, m.billable_rate_cents
  from public.time_entries e
  join public.time_entry_money m on m.entry_id = e.id
  where e.workspace_id = ws
    and e.entry_date between from_date and to_date
    and (select app.role_in(ws)) = 'manager'
    and (e.member_id = (select app.member_in(ws)) or app.manages_project(e.project_id))
$$;

-- The entries the caller can see in ws from from_date to to_date, with the names the reports
-- show, filtered by every non-null filter. billable_rate_cents is null for a member;
-- cost_rate_cents is null for a manager and a member.
create function app.report_entries(
  p_ws uuid,
  p_from date,
  p_to date,
  p_client_ids uuid[] default null,
  p_project_ids uuid[] default null,
  p_task_ids uuid[] default null,
  p_member_ids uuid[] default null,
  p_billable boolean default null,
  p_project_types public.project_type[] default null
) returns table (
  id uuid,
  entry_date date,
  minutes int,
  billable boolean,
  note text,
  created_at timestamptz,
  member_id uuid,
  member_name text,
  client_id uuid,
  client_name text,
  project_id uuid,
  project_name text,
  project_type public.project_type,
  task_id uuid,
  task_name text,
  billable_rate_cents int,
  cost_rate_cents int
)
  language sql stable security invoker set search_path = ''
as $$
  with ctx as (select app.role_in(p_ws) as role)
  select
    e.id, e.entry_date, e.minutes, e.billable, e.note, e.created_at,
    e.member_id, coalesce(nullif(m.name, ''), m.email::text),
    p.client_id, c.name,
    e.project_id, p.name, p.type,
    e.task_id, t.name,
    case
      when ctx.role in ('owner', 'admin') then coalesce(tm.billable_rate_cents, 0)
      when ctx.role = 'manager' then coalesce(br.billable_rate_cents, 0)
    end,
    case when ctx.role in ('owner', 'admin') then coalesce(tm.cost_rate_cents, 0) end
  from ctx
  join public.time_entries e
    on e.workspace_id = p_ws and e.entry_date between p_from and p_to
  join public.projects p on p.id = e.project_id
  join public.clients c on c.id = p.client_id
  join public.tasks t on t.id = e.task_id
  join public.members m on m.id = e.member_id
  left join public.time_entry_money tm on tm.entry_id = e.id
  left join app.manager_billable_rates(p_ws, p_from, p_to) br on br.entry_id = e.id
  where ctx.role is not null
    and (p_client_ids is null or p.client_id = any (p_client_ids))
    and (p_project_ids is null or e.project_id = any (p_project_ids))
    and (p_task_ids is null or e.task_id = any (p_task_ids))
    and (p_member_ids is null or e.member_id = any (p_member_ids))
    and (p_billable is null or e.billable = p_billable)
    and (p_project_types is null or p.type = any (p_project_types))
$$;

revoke execute on function
  app.month_of(date), app.week_of(date, int),
  app.manager_billable_rates(uuid, date, date),
  app.report_entries(uuid, date, date, uuid[], uuid[], uuid[], uuid[], boolean, public.project_type[])
from public;
grant execute on function
  app.month_of(date), app.week_of(date, int),
  app.manager_billable_rates(uuid, date, date),
  app.report_entries(uuid, date, date, uuid[], uuid[], uuid[], uuid[], boolean, public.project_type[])
to authenticated, service_role;

----------------------------------------------------------------------------------------------
-- Retainers: one row per retainer project per month from p_from's month to p_to's month, for
-- the months its terms cover. The terms that apply to a month are the newest row with
-- effective_from on or before the month's first day, or else the first row that starts inside
-- the month. Owner and admin see every retainer; a manager sees the retainers they manage, so
-- the used minutes are complete; a member gets no rows. cost_cent_minutes is for owner and
-- admin only. archived_on is the project's archive date in the workspace time zone.
----------------------------------------------------------------------------------------------
create function public.report_retainer_months(p_ws uuid, p_from date, p_to date)
  returns table (
    project_id uuid,
    project_name text,
    client_id uuid,
    client_name text,
    archived_on date,
    month date,
    terms_from date,
    monthly_minutes int,
    monthly_fee_cents bigint,
    rollover_months int,
    minutes bigint,
    billable_minutes bigint,
    cost_cent_minutes bigint
  )
  language sql stable security invoker set search_path = ''
as $$
  with ctx as (
    select app.role_in(p_ws) as role, w.timezone
    from public.workspaces w
    where w.id = p_ws
  ),
  proj as (
    select p.id, p.name, p.client_id, c.name as client_name,
      (p.archived_at at time zone ctx.timezone)::date as archived_on
    from ctx
    join public.projects p on p.workspace_id = p_ws and p.type = 'retainer'
    join public.clients c on c.id = p.client_id
    where ctx.role in ('owner', 'admin')
       or (ctx.role = 'manager' and app.manages_project(p.id))
  ),
  months as (
    select gs::date as month
    from generate_series(
      app.month_of(p_from)::timestamp, app.month_of(p_to)::timestamp, interval '1 month'
    ) gs
  ),
  pm as (
    select proj.*, months.month, t.effective_from, t.monthly_minutes, t.monthly_fee_cents,
      t.rollover_months
    from proj
    cross join months
    join lateral (
      select r.effective_from, r.monthly_minutes, r.monthly_fee_cents, r.rollover_months
      from public.retainer_terms r
      where r.project_id = proj.id
        and r.effective_from < (months.month + interval '1 month')::date
      order by (r.effective_from > months.month), abs(r.effective_from - months.month)
      limit 1
    ) t on true
  ),
  used as (
    select e.project_id, app.month_of(e.entry_date) as month,
      sum(e.minutes)::bigint as minutes,
      coalesce(sum(e.minutes) filter (where e.billable), 0)::bigint as billable_minutes,
      coalesce(sum(e.minutes::bigint * tm.cost_rate_cents), 0)::bigint as cost_cent_minutes
    from public.time_entries e
    left join public.time_entry_money tm on tm.entry_id = e.id
    where e.workspace_id = p_ws
      and e.project_id in (select proj.id from proj)
      and e.entry_date >= app.month_of(p_from)
      and e.entry_date < (app.month_of(p_to) + interval '1 month')::date
    group by 1, 2
  )
  select
    pm.id, pm.name, pm.client_id, pm.client_name, pm.archived_on,
    pm.month, pm.effective_from, pm.monthly_minutes, pm.monthly_fee_cents, pm.rollover_months::int,
    coalesce(u.minutes, 0)::bigint,
    coalesce(u.billable_minutes, 0)::bigint,
    case when (select ctx.role from ctx) in ('owner', 'admin')
      then coalesce(u.cost_cent_minutes, 0)::bigint end
  from pm
  left join used u on u.project_id = pm.id and u.month = pm.month
  order by pm.client_name, pm.name, pm.id, pm.month
$$;

----------------------------------------------------------------------------------------------
-- Time: entries grouped by one or two of 'client', 'project', 'task', 'person'.
-- billable_cent_minutes is null for a member.
----------------------------------------------------------------------------------------------
create function public.report_time_groups(
  p_ws uuid,
  p_from date,
  p_to date,
  p_group1 text,
  p_group2 text default null,
  p_client_ids uuid[] default null,
  p_project_ids uuid[] default null,
  p_task_ids uuid[] default null,
  p_member_ids uuid[] default null,
  p_billable boolean default null,
  p_project_types public.project_type[] default null
) returns table (
  key1 uuid,
  label1 text,
  key2 uuid,
  label2 text,
  minutes bigint,
  billable_minutes bigint,
  billable_cent_minutes bigint
)
  language sql stable security invoker set search_path = ''
as $$
  select g.k1, g.l1, g.k2, g.l2, g.minutes, g.billable_minutes, g.billable_cent_minutes
  from (
    select
      case p_group1 when 'client' then r.client_id when 'project' then r.project_id
        when 'task' then r.task_id when 'person' then r.member_id end as k1,
      case p_group1 when 'client' then r.client_name when 'project' then r.project_name
        when 'task' then r.task_name when 'person' then r.member_name end as l1,
      case p_group2 when 'client' then r.client_id when 'project' then r.project_id
        when 'task' then r.task_id when 'person' then r.member_id end as k2,
      case p_group2 when 'client' then r.client_name when 'project' then r.project_name
        when 'task' then r.task_name when 'person' then r.member_name end as l2,
      sum(r.minutes)::bigint as minutes,
      coalesce(sum(r.minutes) filter (where r.billable), 0)::bigint as billable_minutes,
      sum(r.minutes::bigint * r.billable_rate_cents)::bigint as billable_cent_minutes
    from app.report_entries(
      p_ws, p_from, p_to, p_client_ids, p_project_ids, p_task_ids, p_member_ids, p_billable,
      p_project_types
    ) r
    group by 1, 2, 3, 4
  ) g
  order by lower(g.l1), g.k1, lower(g.l2), g.k2
$$;

-- The detailed entry list, sorted and paged. p_sort is one of 'date', 'person', 'client',
-- 'project', 'task', 'minutes'; ties sort by date (newest first), then creation time.
-- total_count and total_minutes cover every row that matches, before paging.
create function public.report_time_entries(
  p_ws uuid,
  p_from date,
  p_to date,
  p_client_ids uuid[] default null,
  p_project_ids uuid[] default null,
  p_task_ids uuid[] default null,
  p_member_ids uuid[] default null,
  p_billable boolean default null,
  p_project_types public.project_type[] default null,
  p_sort text default 'date',
  p_desc boolean default true,
  p_limit int default 100,
  p_offset int default 0
) returns table (
  id uuid,
  entry_date date,
  member_id uuid,
  member_name text,
  client_id uuid,
  client_name text,
  project_id uuid,
  project_name text,
  project_type public.project_type,
  task_id uuid,
  task_name text,
  note text,
  minutes int,
  billable boolean,
  billable_rate_cents int,
  total_count bigint,
  total_minutes bigint
)
  language sql stable security invoker set search_path = ''
as $$
  select
    r.id, r.entry_date, r.member_id, r.member_name, r.client_id, r.client_name,
    r.project_id, r.project_name, r.project_type, r.task_id, r.task_name, r.note,
    r.minutes, r.billable, r.billable_rate_cents,
    count(*) over (),
    sum(r.minutes) over ()
  from app.report_entries(
    p_ws, p_from, p_to, p_client_ids, p_project_ids, p_task_ids, p_member_ids, p_billable,
    p_project_types
  ) r
  order by
    case when p_sort = 'date' and not p_desc then r.entry_date end asc,
    case when p_sort = 'date' and p_desc then r.entry_date end desc,
    case when p_sort = 'minutes' and not p_desc then r.minutes end asc,
    case when p_sort = 'minutes' and p_desc then r.minutes end desc,
    case when p_sort = 'person' and not p_desc then lower(r.member_name) end asc,
    case when p_sort = 'person' and p_desc then lower(r.member_name) end desc,
    case when p_sort = 'client' and not p_desc then lower(r.client_name) end asc,
    case when p_sort = 'client' and p_desc then lower(r.client_name) end desc,
    case when p_sort = 'project' and not p_desc then lower(r.project_name) end asc,
    case when p_sort = 'project' and p_desc then lower(r.project_name) end desc,
    case when p_sort = 'task' and not p_desc then lower(r.task_name) end asc,
    case when p_sort = 'task' and p_desc then lower(r.task_name) end desc,
    r.entry_date desc, r.created_at desc, r.id
  limit least(greatest(coalesce(p_limit, 100), 1), 1000)
  offset greatest(coalesce(p_offset, 0), 0)
$$;

----------------------------------------------------------------------------------------------
-- Capacity: one row per person per period from p_from to p_to. p_period is 'day', 'week'
-- (starting on the workspace's week_starts_on) or 'month'. Owner and admin see every member row,
-- archived ones included (the caller decides which periods count them); a manager or member
-- sees only their own row, because they cannot see other people's entries.
-- logged and billable exclude time-off projects; time_off_minutes is time on them.
----------------------------------------------------------------------------------------------
create function public.report_capacity(p_ws uuid, p_from date, p_to date, p_period text)
  returns table (
    member_id uuid,
    member_name text,
    weekly_capacity_minutes int,
    archived_on date,
    period_start date,
    logged_minutes bigint,
    billable_minutes bigint,
    time_off_minutes bigint,
    entry_count bigint
  )
  language sql stable security invoker set search_path = ''
as $$
  with ctx as (
    select app.role_in(p_ws) as role, app.member_in(p_ws) as me, w.timezone,
      w.week_starts_on::int as week_starts_on
    from public.workspaces w
    where w.id = p_ws
  ),
  people as (
    select m.id, coalesce(nullif(m.name, ''), m.email::text) as name,
      m.weekly_capacity_minutes,
      (m.archived_at at time zone ctx.timezone)::date as archived_on
    from ctx
    join public.members m on m.workspace_id = p_ws
    where ctx.role in ('owner', 'admin')
       or (ctx.role is not null and m.id = ctx.me)
  ),
  periods as (
    select gs::date as period_start
    from ctx, generate_series(
      (case p_period
        when 'day' then p_from
        when 'week' then app.week_of(p_from, ctx.week_starts_on)
        else app.month_of(p_from) end)::timestamp,
      p_to::timestamp,
      case p_period
        when 'day' then interval '1 day'
        when 'week' then interval '7 days'
        else interval '1 month' end
    ) gs
  ),
  sums as (
    select r.member_id,
      case p_period
        when 'day' then r.entry_date
        when 'week' then app.week_of(r.entry_date, ctx.week_starts_on)
        else app.month_of(r.entry_date) end as period_start,
      coalesce(sum(r.minutes) filter (where r.project_type <> 'time_off'), 0)::bigint as logged,
      coalesce(sum(r.minutes) filter (where r.project_type <> 'time_off' and r.billable), 0)::bigint
        as billable,
      coalesce(sum(r.minutes) filter (where r.project_type = 'time_off'), 0)::bigint as time_off,
      count(*)::bigint as n
    from ctx, app.report_entries(p_ws, p_from, p_to) r
    group by 1, 2
  )
  select
    people.id, people.name, people.weekly_capacity_minutes, people.archived_on,
    periods.period_start,
    coalesce(s.logged, 0)::bigint, coalesce(s.billable, 0)::bigint,
    coalesce(s.time_off, 0)::bigint, coalesce(s.n, 0)::bigint
  from people
  cross join periods
  left join sums s on s.member_id = people.id and s.period_start = periods.period_start
  order by lower(people.name), people.id, periods.period_start
$$;

-- Hourly and fixed-fee projects with a budget in minutes and an end date on or after p_from,
-- not archived, starting on or before p_to (or with no start date), with every minute logged to
-- them on any date and the first and last entry dates. Owner and admin only: the remaining
-- budget needs everyone's entries.
create function public.report_budget_projects(p_ws uuid, p_from date, p_to date)
  returns table (
    project_id uuid,
    project_name text,
    project_type public.project_type,
    client_id uuid,
    client_name text,
    budget_minutes int,
    starts_on date,
    ends_on date,
    logged_minutes bigint,
    first_entry_on date,
    last_entry_on date
  )
  language sql stable security invoker set search_path = ''
as $$
  select p.id, p.name, p.type, p.client_id, c.name, p.budget_minutes, p.starts_on, p.ends_on,
    coalesce(u.minutes, 0)::bigint, u.first_on, u.last_on
  from public.projects p
  join public.clients c on c.id = p.client_id
  left join lateral (
    select sum(e.minutes) as minutes, min(e.entry_date) as first_on, max(e.entry_date) as last_on
    from public.time_entries e
    where e.project_id = p.id and e.workspace_id = p_ws
  ) u on true
  where p.workspace_id = p_ws
    and (select app.role_in(p_ws)) in ('owner', 'admin')
    and p.type in ('hourly', 'fixed_fee')
    and p.archived_at is null
    and p.budget_minutes is not null
    and p.ends_on is not null
    and p.ends_on >= p_from
    and (p.starts_on is null or p.starts_on <= p_to)
  order by lower(c.name), lower(p.name), p.id
$$;

----------------------------------------------------------------------------------------------
-- Efficiency: minutes and money per project from p_from to p_to. Owner and admin see every
-- project; a manager sees the projects they manage, with billable money and no cost; a member
-- gets no rows.
----------------------------------------------------------------------------------------------
create function public.report_efficiency_projects(p_ws uuid, p_from date, p_to date)
  returns table (
    project_id uuid,
    project_name text,
    project_type public.project_type,
    client_id uuid,
    client_name text,
    minutes bigint,
    billable_minutes bigint,
    billable_cent_minutes bigint,
    cost_cent_minutes bigint
  )
  language sql stable security invoker set search_path = ''
as $$
  with ctx as (select app.role_in(p_ws) as role)
  select
    r.project_id, r.project_name, r.project_type, r.client_id, r.client_name,
    sum(r.minutes)::bigint,
    coalesce(sum(r.minutes) filter (where r.billable), 0)::bigint,
    sum(r.minutes::bigint * r.billable_rate_cents)::bigint,
    sum(r.minutes::bigint * r.cost_rate_cents)::bigint
  from ctx, app.report_entries(p_ws, p_from, p_to) r
  where ctx.role in ('owner', 'admin')
     or (ctx.role = 'manager' and app.manages_project(r.project_id))
  group by r.project_id, r.project_name, r.project_type, r.client_id, r.client_name
  order by lower(r.client_name), lower(r.project_name), r.project_id
$$;

revoke execute on function
  public.report_retainer_months(uuid, date, date),
  public.report_time_groups(uuid, date, date, text, text, uuid[], uuid[], uuid[], uuid[], boolean, public.project_type[]),
  public.report_time_entries(uuid, date, date, uuid[], uuid[], uuid[], uuid[], boolean, public.project_type[], text, boolean, int, int),
  public.report_capacity(uuid, date, date, text),
  public.report_budget_projects(uuid, date, date),
  public.report_efficiency_projects(uuid, date, date)
from public, anon;
grant execute on function
  public.report_retainer_months(uuid, date, date),
  public.report_time_groups(uuid, date, date, text, text, uuid[], uuid[], uuid[], uuid[], boolean, public.project_type[]),
  public.report_time_entries(uuid, date, date, uuid[], uuid[], uuid[], uuid[], boolean, public.project_type[], text, boolean, int, int),
  public.report_capacity(uuid, date, date, text),
  public.report_budget_projects(uuid, date, date),
  public.report_efficiency_projects(uuid, date, date)
to authenticated, service_role;
