-- Read API for workspace API tokens (docs/setup/API.md, src/server/api/read.ts).
--
-- 1. api_tokens.scopes allows three more scopes: reports:read (time entries, hours, retainers,
--    clients, projects and people without money), rates:read (adds billable rates and amounts,
--    retainer fees and fee per hour) and people:read (adds people's emails).
--
-- 2. The report functions of 0010 and 0012 read the caller's role with app.role_in, which is null
--    for the service role, so a token (a service identity with no signed-in person) cannot use
--    them. Their bodies move into app.*_as variants that take the role as an argument; the public
--    functions keep their signatures and pass app.role_in(p_ws), so the app reads exactly as
--    before. Row-level security still applies to a signed-in caller of the variants.
--
-- 3. public.api_* functions are the token's reads. They are callable by the service role only
--    (never anon or authenticated), take the workspace id that the server took from the token, and
--    call the variants with the role 'admin': every entry and retainer of that one workspace,
--    billable rates, and never cost (the variants return cost to the role 'owner' only, and no
--    api_* function returns a cost, margin or cost rate column). The server drops the billable
--    columns unless the token has rates:read and the emails unless it has people:read.

----------------------------------------------------------------------------------------------
-- 1. Scopes
----------------------------------------------------------------------------------------------

alter table public.api_tokens drop constraint api_tokens_scopes_check;
alter table public.api_tokens add constraint api_tokens_scopes_check check (
  scopes <@ array['usage:write', 'reports:read', 'rates:read', 'people:read']::text[]
  and cardinality(scopes) >= 1
  -- rates:read and people:read only add fields to reads.
  and (not (scopes && array['rates:read', 'people:read']::text[]) or 'reports:read' = any (scopes))
);

----------------------------------------------------------------------------------------------
-- 2. Report functions with the role as an argument
----------------------------------------------------------------------------------------------

-- The body of app.report_entries (0012), with p_role in place of app.role_in(p_ws).
create function app.report_entries_as(
  p_ws uuid,
  p_role public.member_role,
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
  select
    e.id, e.entry_date, e.minutes, e.billable, e.note, e.created_at,
    e.member_id, coalesce(nullif(m.name, ''), m.email::text),
    p.client_id, c.name,
    e.project_id, p.name, p.type,
    e.task_id, t.name,
    case
      when p_role in ('owner', 'admin') then coalesce(tm.billable_rate_cents, 0)
      when p_role = 'manager' then coalesce(br.billable_rate_cents, 0)
    end,
    case when p_role = 'owner' then coalesce(tc.cost_rate_cents, 0) end
  from public.time_entries e
  join public.projects p on p.id = e.project_id
  join public.clients c on c.id = p.client_id
  join public.tasks t on t.id = e.task_id
  join public.members m on m.id = e.member_id
  left join public.time_entry_money tm on tm.entry_id = e.id
  left join public.time_entry_costs tc on tc.entry_id = e.id
  left join app.manager_billable_rates(p_ws, p_from, p_to) br on br.entry_id = e.id
  where p_role is not null
    and e.workspace_id = p_ws and e.entry_date between p_from and p_to
    and (p_client_ids is null or p.client_id = any (p_client_ids))
    and (p_project_ids is null or e.project_id = any (p_project_ids))
    and (p_task_ids is null or e.task_id = any (p_task_ids))
    and (p_member_ids is null or e.member_id = any (p_member_ids))
    and (p_billable is null or e.billable = p_billable)
    and (p_project_types is null or p.type = any (p_project_types))
$$;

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
  select * from app.report_entries_as(
    p_ws, app.role_in(p_ws), p_from, p_to, p_client_ids, p_project_ids, p_task_ids, p_member_ids,
    p_billable, p_project_types
  )
$$;

-- report_time_groups (0010) with the role as an argument, plus the number of entries in each group.
create function app.report_time_groups_as(
  p_ws uuid,
  p_role public.member_role,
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
  billable_cent_minutes bigint,
  entries bigint
)
  language sql stable security invoker set search_path = ''
as $$
  select g.k1, g.l1, g.k2, g.l2, g.minutes, g.billable_minutes, g.billable_cent_minutes, g.entries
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
      sum(r.minutes::bigint * r.billable_rate_cents)::bigint as billable_cent_minutes,
      count(*)::bigint as entries
    from app.report_entries_as(
      p_ws, p_role, p_from, p_to, p_client_ids, p_project_ids, p_task_ids, p_member_ids,
      p_billable, p_project_types
    ) r
    group by 1, 2, 3, 4
  ) g
  order by lower(g.l1), g.k1, lower(g.l2), g.k2
$$;

create or replace function public.report_time_groups(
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
  select g.key1, g.label1, g.key2, g.label2, g.minutes, g.billable_minutes, g.billable_cent_minutes
  from app.report_time_groups_as(
    p_ws, app.role_in(p_ws), p_from, p_to, p_group1, p_group2, p_client_ids, p_project_ids,
    p_task_ids, p_member_ids, p_billable, p_project_types
  ) g
$$;

-- report_time_entries (0010) with the role as an argument.
create function app.report_time_entries_as(
  p_ws uuid,
  p_role public.member_role,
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
  from app.report_entries_as(
    p_ws, p_role, p_from, p_to, p_client_ids, p_project_ids, p_task_ids, p_member_ids, p_billable,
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

create or replace function public.report_time_entries(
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
  select * from app.report_time_entries_as(
    p_ws, app.role_in(p_ws), p_from, p_to, p_client_ids, p_project_ids, p_task_ids, p_member_ids,
    p_billable, p_project_types, p_sort, p_desc, p_limit, p_offset
  )
$$;

-- report_retainer_months (0012) with the role as an argument.
create function app.report_retainer_months_as(p_ws uuid, p_role public.member_role, p_from date, p_to date)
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
    select p_role as role, w.timezone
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
    case when p_role = 'owner' then coalesce(u.cost_cent_minutes, 0)::bigint end
  from pm
  left join used u on u.project_id = pm.id and u.month = pm.month
  order by pm.client_name, pm.name, pm.id, pm.month
$$;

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
  select * from app.report_retainer_months_as(p_ws, app.role_in(p_ws), p_from, p_to)
$$;

revoke execute on function
  app.report_entries_as(uuid, public.member_role, date, date, uuid[], uuid[], uuid[], uuid[], boolean, public.project_type[]),
  app.report_time_groups_as(uuid, public.member_role, date, date, text, text, uuid[], uuid[], uuid[], uuid[], boolean, public.project_type[]),
  app.report_time_entries_as(uuid, public.member_role, date, date, uuid[], uuid[], uuid[], uuid[], boolean, public.project_type[], text, boolean, int, int),
  app.report_retainer_months_as(uuid, public.member_role, date, date)
from public, anon;
-- authenticated needs them because the public report functions run as the caller. Schema app is
-- not exposed through the API, and row-level security limits a signed-in caller to the rows and
-- money columns their own role may read, whatever role they pass.
grant execute on function
  app.report_entries_as(uuid, public.member_role, date, date, uuid[], uuid[], uuid[], uuid[], boolean, public.project_type[]),
  app.report_time_groups_as(uuid, public.member_role, date, date, text, text, uuid[], uuid[], uuid[], uuid[], boolean, public.project_type[]),
  app.report_time_entries_as(uuid, public.member_role, date, date, uuid[], uuid[], uuid[], uuid[], boolean, public.project_type[], text, boolean, int, int),
  app.report_retainer_months_as(uuid, public.member_role, date, date)
to authenticated, service_role;

----------------------------------------------------------------------------------------------
-- 3. The token's reads (service role only)
----------------------------------------------------------------------------------------------

-- One page of entries, in date order (newest first), with what the report functions do not
-- return: the task group, the source, the Asana task name and the person's own name and email
-- (the server shows the email only with people:read).
create function public.api_time_entries(
  p_ws uuid,
  p_from date,
  p_to date,
  p_client_ids uuid[] default null,
  p_project_ids uuid[] default null,
  p_member_ids uuid[] default null,
  p_billable boolean default null,
  p_limit int default 100,
  p_offset int default 0
) returns table (
  id uuid,
  entry_date date,
  client_id uuid,
  client_name text,
  project_id uuid,
  project_name text,
  task_id uuid,
  task_name text,
  task_group_name text,
  member_id uuid,
  member_own_name text,
  member_email text,
  minutes int,
  billable boolean,
  note text,
  source text,
  asana_task_gid text,
  asana_task_name text,
  billable_rate_cents int,
  total_count bigint,
  total_minutes bigint
)
  language sql stable security invoker set search_path = ''
as $$
  select
    r.id, r.entry_date, r.client_id, r.client_name, r.project_id, r.project_name,
    r.task_id, r.task_name, tg.name, r.member_id, m.name, m.email::text,
    r.minutes, r.billable, r.note, e.source::text, e.asana_task_gid, e.asana_task_name,
    r.billable_rate_cents, r.total_count, r.total_minutes
  from app.report_time_entries_as(
    p_ws, 'admin', p_from, p_to, p_client_ids, p_project_ids, null, p_member_ids, p_billable, null,
    'date', true, p_limit, p_offset
  ) with ordinality r
  join public.time_entries e on e.id = r.id
  join public.members m on m.id = r.member_id
  join public.tasks t on t.id = r.task_id
  left join public.task_groups tg on tg.id = t.group_id
  order by r.ordinality
$$;

-- Minutes, billable minutes, billable cent-minutes and entries by one or two of 'client',
-- 'project', 'task', 'person'.
create function public.api_time_groups(
  p_ws uuid,
  p_from date,
  p_to date,
  p_group1 text,
  p_group2 text default null,
  p_client_ids uuid[] default null,
  p_project_ids uuid[] default null,
  p_member_ids uuid[] default null,
  p_billable boolean default null
) returns table (
  key1 uuid,
  label1 text,
  key2 uuid,
  label2 text,
  minutes bigint,
  billable_minutes bigint,
  billable_cent_minutes bigint,
  entries bigint
)
  language sql stable security invoker set search_path = ''
as $$
  select * from app.report_time_groups_as(
    p_ws, 'admin', p_from, p_to, p_group1, p_group2, p_client_ids, p_project_ids, null,
    p_member_ids, p_billable, null
  )
$$;

-- Retainer months as report_retainer_months returns them to an admin, without the cost column.
create function public.api_retainer_months(p_ws uuid, p_from date, p_to date)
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
    billable_minutes bigint
  )
  language sql stable security invoker set search_path = ''
as $$
  select r.project_id, r.project_name, r.client_id, r.client_name, r.archived_on, r.month,
    r.terms_from, r.monthly_minutes, r.monthly_fee_cents, r.rollover_months, r.minutes,
    r.billable_minutes
  from app.report_retainer_months_as(p_ws, 'admin', p_from, p_to) r
$$;

-- Billed amounts from the month of p_from to p_to, for the retainer fee rule (revenue.ts).
create function public.api_project_billings(p_ws uuid, p_from date, p_to date)
  returns table (project_id uuid, month date, amount_cents bigint, project_type public.project_type, client_id uuid, client_name text)
  language sql stable security invoker set search_path = ''
as $$
  select b.project_id, b.month, b.amount_cents::bigint, p.type, p.client_id, c.name
  from public.project_billings b
  join public.projects p on p.id = b.project_id
  join public.clients c on c.id = p.client_id
  where b.workspace_id = p_ws and b.month >= app.month_of(p_from) and b.month <= p_to
  order by b.project_id, b.month
$$;

create function public.api_clients(p_ws uuid)
  returns table (id uuid, name text, parent_id uuid, archived boolean)
  language sql stable security invoker set search_path = ''
as $$
  select c.id, c.name, c.parent_id, c.archived_at is not null
  from public.clients c
  where c.workspace_id = p_ws
  order by lower(c.name), c.id
$$;

create function public.api_projects(p_ws uuid)
  returns table (
    id uuid, name text, client_id uuid, client_name text, type public.project_type,
    starts_on date, ends_on date, budget_minutes int, budget_cents bigint, archived boolean
  )
  language sql stable security invoker set search_path = ''
as $$
  select p.id, p.name, p.client_id, c.name, p.type, p.starts_on, p.ends_on, p.budget_minutes,
    p.budget_cents, p.archived_at is not null
  from public.projects p
  join public.clients c on c.id = p.client_id
  where p.workspace_id = p_ws
  order by lower(c.name), lower(p.name), p.id
$$;

-- People who were not removed from the workspace (removed people keep their entries' names).
create function public.api_people(p_ws uuid)
  returns table (id uuid, name text, email text, role public.member_role, weekly_capacity_minutes int, tracks_time boolean, archived boolean)
  language sql stable security invoker set search_path = ''
as $$
  select m.id, m.name, m.email::text, m.role, m.weekly_capacity_minutes, m.tracks_time,
    m.archived_at is not null
  from public.members m
  where m.workspace_id = p_ws and m.removed_at is null
  order by lower(coalesce(nullif(m.name, ''), m.email::text)), m.id
$$;

revoke execute on function
  public.api_time_entries(uuid, date, date, uuid[], uuid[], uuid[], boolean, int, int),
  public.api_time_groups(uuid, date, date, text, text, uuid[], uuid[], uuid[], boolean),
  public.api_retainer_months(uuid, date, date),
  public.api_project_billings(uuid, date, date),
  public.api_clients(uuid),
  public.api_projects(uuid),
  public.api_people(uuid)
from public, anon, authenticated;
grant execute on function
  public.api_time_entries(uuid, date, date, uuid[], uuid[], uuid[], boolean, int, int),
  public.api_time_groups(uuid, date, date, text, text, uuid[], uuid[], uuid[], boolean),
  public.api_retainer_months(uuid, date, date),
  public.api_project_billings(uuid, date, date),
  public.api_clients(uuid),
  public.api_projects(uuid),
  public.api_people(uuid)
to service_role;
