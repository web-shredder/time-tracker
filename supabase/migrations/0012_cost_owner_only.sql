-- Cost rates are owner only.
--
-- Cost rates come from salaries, so only an owner may read or write anything that reveals one.
-- Before this migration an admin could read member_rates rows of kind 'cost', the cost_rate_cents
-- column of time_entry_money, and every cost figure in the reports.
--
-- 1. Each entry's cost rate moves out of time_entry_money into its own table, time_entry_costs,
--    which only an owner can select. time_entry_money keeps the billable rate only, so owner and
--    admin still read it directly and a later query on it cannot reach a cost rate. Every
--    existing row is copied before the column is dropped.
-- 2. member_rates: an owner reads and writes every row; an admin reads and writes billable rows
--    only; a manager reads billable rows only.
-- 3. app.refresh_entry_money (the entry and rate triggers, 0003 and 0006) writes the billable
--    rate to time_entry_money and the cost rate to time_entry_costs. It still does nothing while
--    app.importing is 'on'; the Harvest import writes both tables itself.
-- 4. The report functions return cost only to an owner. For everyone else cost is null, so
--    margin, margin per hour and over-allotment cost (computed from cost in src/domain/reports)
--    are null too.

----------------------------------------------------------------------------------------------
-- time_entry_costs
----------------------------------------------------------------------------------------------

-- The cost rate that applied to an entry on its date. Written only by triggers and the import.
-- Readable by an owner only.
create table public.time_entry_costs (
  entry_id uuid primary key references public.time_entries (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  cost_rate_cents int not null default 0
);

alter table public.time_entry_costs enable row level security;

revoke all on public.time_entry_costs from anon, authenticated;
grant select on public.time_entry_costs to authenticated;
grant all on public.time_entry_costs to service_role;

create policy time_entry_costs_select on public.time_entry_costs for select to authenticated
  using (app.role_in(workspace_id) = 'owner');

-- A row never moves between workspaces (0008).
create trigger block_workspace_move before update of workspace_id on public.time_entry_costs
  for each row execute function app.block_workspace_move();

-- Copy every stored cost rate, including the ones in closed months.
insert into public.time_entry_costs (entry_id, workspace_id, cost_rate_cents)
select m.entry_id, m.workspace_id, m.cost_rate_cents
from public.time_entry_money m;

----------------------------------------------------------------------------------------------
-- member_rates policies
----------------------------------------------------------------------------------------------

drop policy member_rates_select on public.member_rates;
drop policy member_rates_insert on public.member_rates;
drop policy member_rates_update on public.member_rates;
drop policy member_rates_delete on public.member_rates;

-- Every row for an owner; billable rows for an admin or a manager.
create policy member_rates_select on public.member_rates for select to authenticated
  using (
    app.role_in(workspace_id) = 'owner'
    or (kind = 'billable' and app.role_in(workspace_id) in ('admin', 'manager'))
  );
-- An owner writes every row; an admin writes billable rows only.
create policy member_rates_insert on public.member_rates for insert to authenticated
  with check (
    app.role_in(workspace_id) = 'owner'
    or (kind = 'billable' and app.role_in(workspace_id) = 'admin')
  );
create policy member_rates_update on public.member_rates for update to authenticated
  using (
    app.role_in(workspace_id) = 'owner'
    or (kind = 'billable' and app.role_in(workspace_id) = 'admin')
  )
  with check (
    app.role_in(workspace_id) = 'owner'
    or (kind = 'billable' and app.role_in(workspace_id) = 'admin')
  );
create policy member_rates_delete on public.member_rates for delete to authenticated
  using (
    app.role_in(workspace_id) = 'owner'
    or (kind = 'billable' and app.role_in(workspace_id) = 'admin')
  );

----------------------------------------------------------------------------------------------
-- Rate snapshot: billable to time_entry_money, cost to time_entry_costs
----------------------------------------------------------------------------------------------

create or replace function app.refresh_entry_money(
  ws uuid,
  entry uuid default null,
  member uuid default null,
  project uuid default null,
  from_date date default null
) returns void
  language sql volatile security definer set search_path = ''
as $$
  insert into public.time_entry_money (entry_id, workspace_id, billable_rate_cents)
  select
    e.id,
    e.workspace_id,
    case when e.billable then coalesce(
      pmr.rate_cents,
      pr.rate_cents,
      (select r.cents from public.member_rates r
        where r.member_id = e.member_id and r.kind = 'billable' and r.effective_from <= e.entry_date
        order by r.effective_from desc limit 1),
      0
    ) else 0 end
  from public.time_entries e
  left join public.project_member_rates pmr
    on pmr.project_id = e.project_id and pmr.member_id = e.member_id
  left join public.project_rates pr on pr.project_id = e.project_id
  where e.workspace_id = ws
    and coalesce(current_setting('app.importing', true), '') <> 'on'
    and (entry is null or e.id = entry)
    and (member is null or e.member_id = member)
    and (project is null or e.project_id = project)
    and (from_date is null or e.entry_date >= from_date)
    and not app.month_is_locked(e.workspace_id, e.entry_date)
  on conflict (entry_id) do update set
    workspace_id = excluded.workspace_id,
    billable_rate_cents = excluded.billable_rate_cents;

  insert into public.time_entry_costs (entry_id, workspace_id, cost_rate_cents)
  select
    e.id,
    e.workspace_id,
    coalesce(
      (select r.cents from public.member_rates r
        where r.member_id = e.member_id and r.kind = 'cost' and r.effective_from <= e.entry_date
        order by r.effective_from desc limit 1),
      0
    )
  from public.time_entries e
  where e.workspace_id = ws
    and coalesce(current_setting('app.importing', true), '') <> 'on'
    and (entry is null or e.id = entry)
    and (member is null or e.member_id = member)
    and (project is null or e.project_id = project)
    and (from_date is null or e.entry_date >= from_date)
    and not app.month_is_locked(e.workspace_id, e.entry_date)
  on conflict (entry_id) do update set
    workspace_id = excluded.workspace_id,
    cost_rate_cents = excluded.cost_rate_cents;
$$;

----------------------------------------------------------------------------------------------
-- Reports: cost for an owner only
----------------------------------------------------------------------------------------------

-- The entries the caller can see in ws from from_date to to_date, with the names the reports
-- show. billable_rate_cents is null for a member; cost_rate_cents is null for everyone but an
-- owner (and time_entry_costs returns no rows to anyone else).
create or replace function app.report_entries(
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
    case when ctx.role = 'owner' then coalesce(tc.cost_rate_cents, 0) end
  from ctx
  join public.time_entries e
    on e.workspace_id = p_ws and e.entry_date between p_from and p_to
  join public.projects p on p.id = e.project_id
  join public.clients c on c.id = p.client_id
  join public.tasks t on t.id = e.task_id
  join public.members m on m.id = e.member_id
  left join public.time_entry_money tm on tm.entry_id = e.id
  left join public.time_entry_costs tc on tc.entry_id = e.id
  left join app.manager_billable_rates(p_ws, p_from, p_to) br on br.entry_id = e.id
  where ctx.role is not null
    and (p_client_ids is null or p.client_id = any (p_client_ids))
    and (p_project_ids is null or e.project_id = any (p_project_ids))
    and (p_task_ids is null or e.task_id = any (p_task_ids))
    and (p_member_ids is null or e.member_id = any (p_member_ids))
    and (p_billable is null or e.billable = p_billable)
    and (p_project_types is null or p.type = any (p_project_types))
$$;

-- Retainers (0010), with cost_cent_minutes for an owner only; null for everyone else.
create or replace function public.report_retainer_months(p_ws uuid, p_from date, p_to date)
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
      coalesce(sum(e.minutes::bigint * tc.cost_rate_cents), 0)::bigint as cost_cent_minutes
    from public.time_entries e
    left join public.time_entry_costs tc on tc.entry_id = e.id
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
    case when (select ctx.role from ctx) = 'owner'
      then coalesce(u.cost_cent_minutes, 0)::bigint end
  from pm
  left join used u on u.project_id = pm.id and u.month = pm.month
  order by pm.client_name, pm.name, pm.id, pm.month
$$;

-- report_efficiency_projects (0010) sums app.report_entries' cost_rate_cents, which is now null
-- for everyone but an owner, so its cost_cent_minutes is null for them without a change here.

----------------------------------------------------------------------------------------------
-- time_entry_money: billable only
----------------------------------------------------------------------------------------------

alter table public.time_entry_money drop column cost_rate_cents;

comment on table public.time_entry_money is
  'The billable rate that applied to an entry on its date. Written only by triggers and the import. Readable by owner and admin. Cost rates are in time_entry_costs.';
comment on table public.time_entry_costs is
  'The cost rate that applied to an entry on its date. Written only by triggers and the import. Readable by an owner only.';
