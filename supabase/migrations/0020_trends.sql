-- Trends: sums per month (and per week) for the Agency health, Client health and Team health
-- screens.
--
-- The public functions are security invoker, take the workspace and a date range, and return
-- raw sums; the formulas are pure TypeScript in src/domain/trends. Visibility:
--
--   owner     every project and person; billable amounts and cost
--   admin     every project and person; billable amounts; cost is null
--   manager   the projects they manage, with billable amounts and no cost, and their own row
--             in the person functions
--   member    no project rows; their own row in the person functions
--
-- Speed. Row-level security on time_entries, time_entry_money and time_entry_costs calls
-- app.role_in once per row; over the 13,000 entries of 24 months in one real workspace that
-- alone took 0.9 to 2 seconds per function. So the entry scans run in the app.trend_* helpers
-- below, which are security definer like app.manager_billable_rates: each one reads the caller's
-- role and member id once with app.role_in and app.member_in, and returns to that role exactly
-- the rows the policies would (owner and admin: the workspace; manager: managed projects or
-- their own entries; member: their own entries), with cost only for an owner, the same rule as
-- time_entry_costs. They are in schema app, which PostgREST does not expose, and only the
-- public functions call them. Names come from members, projects and clients under their
-- policies in the public functions.
--
-- Money is in cent-minutes (minutes x hourly rate in cents), divided by 60 once in TypeScript.
-- Each entry range reads the index time_entries_workspace_date_idx (workspace_id, entry_date).

----------------------------------------------------------------------------------------------
-- Helpers (schema app, security definer, one role check per call)
----------------------------------------------------------------------------------------------

-- The projects the caller manages in ws, for a manager; empty for everyone else.
create function app.managed_projects(ws uuid) returns setof uuid
  language sql stable security definer set search_path = ''
as $$
  select pm.project_id
  from public.project_members pm
  join public.members m on m.id = pm.member_id
  where pm.workspace_id = ws and pm.is_manager
    and m.workspace_id = ws and m.user_id = auth.uid() and m.archived_at is null and m.role = 'manager'
$$;

-- Per project and month: minutes, billable minutes, billable amount, cost (owner only) and
-- minutes from imported entries.
create function app.trend_project_sums(p_ws uuid, p_from date, p_to date)
  returns table (
    project_id uuid,
    month date,
    minutes bigint,
    billable_minutes bigint,
    billable_cent_minutes bigint,
    cost_cent_minutes bigint,
    imported_minutes bigint
  )
  language sql stable security definer set search_path = ''
as $$
  with ctx as (select app.role_in(p_ws) as role),
  managed as (select app.managed_projects(p_ws) as id)
  select e.project_id, app.month_of(e.entry_date),
    sum(e.minutes)::bigint,
    coalesce(sum(e.minutes) filter (where e.billable), 0)::bigint,
    -- The Efficiency report's billable amount: minutes x the entry's billable rate (0 when not billable).
    sum(e.minutes::bigint * coalesce(tm.billable_rate_cents, 0))::bigint,
    case when (select role from ctx) = 'owner' then sum(e.minutes::bigint * coalesce(tc.cost_rate_cents, 0))::bigint end,
    coalesce(sum(e.minutes) filter (where e.source = 'import'), 0)::bigint
  from public.time_entries e
  left join public.time_entry_money tm on tm.entry_id = e.id
  left join public.time_entry_costs tc on tc.entry_id = e.id and (select role from ctx) = 'owner'
  where e.workspace_id = p_ws
    and e.entry_date between p_from and p_to
    and (
      (select role from ctx) in ('owner', 'admin')
      or ((select role from ctx) = 'manager' and e.project_id in (select id from managed))
    )
  group by 1, 2
$$;

-- Per person and period ('week' or 'month'): minutes on work (time off excluded), billable
-- minutes, time off, entries, internal minutes, client-work minutes and clients worked on.
-- Owner and admin: everyone; anyone else: their own entries.
create function app.trend_member_sums(p_ws uuid, p_from date, p_to date, p_period text)
  returns table (
    member_id uuid,
    period_start date,
    logged_minutes bigint,
    billable_minutes bigint,
    time_off_minutes bigint,
    entry_count bigint,
    internal_minutes bigint,
    client_minutes bigint,
    client_count bigint
  )
  language sql stable security definer set search_path = ''
as $$
  with ctx as (
    select app.role_in(p_ws) as role, app.member_in(p_ws) as me, w.week_starts_on::int as week_starts_on
    from public.workspaces w where w.id = p_ws
  )
  select e.member_id,
    case when p_period = 'week' then app.week_of(e.entry_date, (select week_starts_on from ctx))
      else app.month_of(e.entry_date) end,
    coalesce(sum(e.minutes) filter (where p.type <> 'time_off'), 0)::bigint,
    coalesce(sum(e.minutes) filter (where p.type <> 'time_off' and e.billable), 0)::bigint,
    coalesce(sum(e.minutes) filter (where p.type = 'time_off'), 0)::bigint,
    count(*)::bigint,
    coalesce(sum(e.minutes) filter (where p.type = 'internal'), 0)::bigint,
    coalesce(sum(e.minutes) filter (where p.type in ('retainer', 'fixed_fee', 'hourly')), 0)::bigint,
    count(distinct p.client_id) filter (where p.type in ('retainer', 'fixed_fee', 'hourly'))::bigint
  from public.time_entries e
  join public.projects p on p.id = e.project_id
  where e.workspace_id = p_ws
    and e.entry_date between p_from and p_to
    and (select role from ctx) is not null
    and ((select role from ctx) in ('owner', 'admin') or e.member_id = (select me from ctx))
  group by 1, 2
$$;

-- Per person: entries written by a person (every source except 'import'), the median days from
-- an entry's date to the day it was created in the workspace's time zone (created ahead of its
-- date counts 0), and the entries created more than 3 days late. Same visibility as above.
create function app.trend_member_logging_sums(p_ws uuid, p_from date, p_to date)
  returns table (member_id uuid, entries bigint, median_delay_days numeric, late_entries bigint)
  language sql stable security definer set search_path = ''
as $$
  with ctx as (
    select app.role_in(p_ws) as role, app.member_in(p_ws) as me, w.timezone
    from public.workspaces w where w.id = p_ws
  ),
  d as (
    select e.member_id,
      greatest(0, (e.created_at at time zone (select timezone from ctx))::date - e.entry_date) as delay
    from public.time_entries e
    where e.workspace_id = p_ws
      and e.entry_date between p_from and p_to
      and e.source <> 'import'
      and (select role from ctx) is not null
      and ((select role from ctx) in ('owner', 'admin') or e.member_id = (select me from ctx))
  )
  select d.member_id, count(*)::bigint,
    (percentile_cont(0.5) within group (order by d.delay))::numeric,
    count(*) filter (where d.delay > 3)::bigint
  from d
  group by d.member_id
$$;

-- Per project: the date of its last entry (any date). Owner and admin: every project; a
-- manager: the projects they manage.
create function app.trend_project_last_entry(p_ws uuid)
  returns table (project_id uuid, last_entry_on date)
  language sql stable security definer set search_path = ''
as $$
  with ctx as (select app.role_in(p_ws) as role),
  managed as (select app.managed_projects(p_ws) as id)
  select e.project_id, max(e.entry_date)
  from public.time_entries e
  where e.workspace_id = p_ws
    and (
      (select role from ctx) in ('owner', 'admin')
      or ((select role from ctx) = 'manager' and e.project_id in (select id from managed))
    )
  group by e.project_id
$$;

revoke execute on function
  app.managed_projects(uuid),
  app.trend_project_sums(uuid, date, date),
  app.trend_member_sums(uuid, date, date, text),
  app.trend_member_logging_sums(uuid, date, date),
  app.trend_project_last_entry(uuid)
from public;
grant execute on function
  app.managed_projects(uuid),
  app.trend_project_sums(uuid, date, date),
  app.trend_member_sums(uuid, date, date, text),
  app.trend_member_logging_sums(uuid, date, date),
  app.trend_project_last_entry(uuid)
to authenticated, service_role;

----------------------------------------------------------------------------------------------
-- Public functions (security invoker)
----------------------------------------------------------------------------------------------

-- Per project and month in the range, with the project and client names.
create function public.trend_project_months(p_ws uuid, p_from date, p_to date)
  returns table (
    project_id uuid,
    project_name text,
    project_type public.project_type,
    client_id uuid,
    client_name text,
    month date,
    minutes bigint,
    billable_minutes bigint,
    billable_cent_minutes bigint,
    cost_cent_minutes bigint,
    imported_minutes bigint
  )
  language sql stable security invoker set search_path = ''
as $$
  select s.project_id, p.name, p.type, p.client_id, c.name, s.month,
    s.minutes, s.billable_minutes, s.billable_cent_minutes, s.cost_cent_minutes, s.imported_minutes
  from app.trend_project_sums(p_ws, p_from, p_to) s
  join public.projects p on p.id = s.project_id
  join public.clients c on c.id = p.client_id
  order by s.month, lower(c.name), lower(p.name), s.project_id
$$;

-- Capacity per person and period, in the shape of report_capacity (0010): one row per person
-- the caller sees and per period from p_from to p_to, zeros where nothing was logged. Owner and
-- admin see everyone; anyone else sees their own row.
create function public.trend_capacity(p_ws uuid, p_from date, p_to date, p_period text)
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
    select m.id, coalesce(nullif(m.name, ''), m.email::text) as name, m.weekly_capacity_minutes,
      (m.archived_at at time zone ctx.timezone)::date as archived_on
    from ctx
    join public.members m on m.workspace_id = p_ws
    where ctx.role in ('owner', 'admin') or (ctx.role is not null and m.id = ctx.me)
  ),
  periods as (
    select gs::date as period_start
    from ctx, generate_series(
      (case when p_period = 'week' then app.week_of(p_from, ctx.week_starts_on) else app.month_of(p_from) end)::timestamp,
      p_to::timestamp,
      case when p_period = 'week' then interval '7 days' else interval '1 month' end
    ) gs
  ),
  sums as (select * from app.trend_member_sums(p_ws, p_from, p_to, case when p_period = 'week' then 'week' else 'month' end))
  select people.id, people.name, people.weekly_capacity_minutes, people.archived_on, periods.period_start,
    coalesce(s.logged_minutes, 0)::bigint, coalesce(s.billable_minutes, 0)::bigint,
    coalesce(s.time_off_minutes, 0)::bigint, coalesce(s.entry_count, 0)::bigint
  from people
  cross join periods
  left join sums s on s.member_id = people.id and s.period_start = periods.period_start
  order by lower(people.name), people.id, periods.period_start
$$;

-- Per person and month: minutes on internal projects, on client work (retainer, fixed fee,
-- hourly), and the number of clients worked on.
create function public.trend_member_months(p_ws uuid, p_from date, p_to date)
  returns table (member_id uuid, month date, internal_minutes bigint, client_minutes bigint, client_count bigint)
  language sql stable security invoker set search_path = ''
as $$
  select s.member_id, s.period_start, s.internal_minutes, s.client_minutes, s.client_count
  from app.trend_member_sums(p_ws, p_from, p_to, 'month') s
  join public.members m on m.id = s.member_id
  order by s.member_id, s.period_start
$$;

-- Per person, logging habits over the range (app.trend_member_logging_sums).
create function public.trend_member_logging(p_ws uuid, p_from date, p_to date)
  returns table (member_id uuid, entries bigint, median_delay_days numeric, late_entries bigint)
  language sql stable security invoker set search_path = ''
as $$
  select s.member_id, s.entries, s.median_delay_days, s.late_entries
  from app.trend_member_logging_sums(p_ws, p_from, p_to) s
  join public.members m on m.id = s.member_id
  order by s.member_id
$$;

-- Per client: the date of the last entry on its projects (time off excluded), for "days since
-- the last entry".
create function public.trend_client_last_entry(p_ws uuid)
  returns table (client_id uuid, last_entry_on date)
  language sql stable security invoker set search_path = ''
as $$
  select p.client_id, max(l.last_entry_on)
  from app.trend_project_last_entry(p_ws) l
  join public.projects p on p.id = l.project_id
  where p.type <> 'time_off'
  group by p.client_id
  order by p.client_id
$$;

-- Retainers per month, in the shape of report_retainer_months (0012), for the trend screens
-- that read 5 to 7 years of retainer history for rollover: the terms come from retainer_terms
-- under its policies as before, and the minutes from app.trend_project_sums. Owner and admin
-- see every retainer; a manager the retainers they manage; a member none. cost_cent_minutes is
-- for an owner only.
create function public.trend_retainer_months(p_ws uuid, p_from date, p_to date)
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
       or (ctx.role = 'manager' and p.id in (select app.managed_projects(p_ws)))
  ),
  months as (
    select gs::date as month
    from generate_series(app.month_of(p_from)::timestamp, app.month_of(p_to)::timestamp, interval '1 month') gs
  ),
  pm as (
    select proj.*, months.month, t.effective_from, t.monthly_minutes, t.monthly_fee_cents, t.rollover_months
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
    select s.project_id, s.month, s.minutes, s.billable_minutes, s.cost_cent_minutes
    from app.trend_project_sums(p_ws, app.month_of(p_from), (app.month_of(p_to) + interval '1 month' - interval '1 day')::date) s
    where s.project_id in (select proj.id from proj)
  )
  select
    pm.id, pm.name, pm.client_id, pm.client_name, pm.archived_on,
    pm.month, pm.effective_from, pm.monthly_minutes, pm.monthly_fee_cents, pm.rollover_months::int,
    coalesce(u.minutes, 0)::bigint,
    coalesce(u.billable_minutes, 0)::bigint,
    case when (select ctx.role from ctx) = 'owner' then coalesce(u.cost_cent_minutes, 0)::bigint end
  from pm
  left join used u on u.project_id = pm.id and u.month = pm.month
  order by pm.client_name, pm.name, pm.id, pm.month
$$;

revoke execute on function
  public.trend_project_months(uuid, date, date),
  public.trend_retainer_months(uuid, date, date),
  public.trend_capacity(uuid, date, date, text),
  public.trend_member_months(uuid, date, date),
  public.trend_member_logging(uuid, date, date),
  public.trend_client_last_entry(uuid)
from public, anon;
grant execute on function
  public.trend_project_months(uuid, date, date),
  public.trend_retainer_months(uuid, date, date),
  public.trend_capacity(uuid, date, date, text),
  public.trend_member_months(uuid, date, date),
  public.trend_member_logging(uuid, date, date),
  public.trend_client_last_entry(uuid)
to authenticated, service_role;
