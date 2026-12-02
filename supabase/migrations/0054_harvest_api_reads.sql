-- Faster /api/v2 reads (follows 0052).
--
-- The hv_* functions of 0052 joined api_ids, whose policy asks the record's own table for each
-- row, and computed ids, names and rates for every matching entry before the page was cut. On a
-- workspace with a full Harvest import that passed the statement timeout. Now:
--   1. app.hv_id and app.hv_touched read one api_ids row by its record (an index lookup, security
--      definer). A caller passes a record id they already read under row-level security, so the
--      integer adds nothing they could not see. Lookups by integer (src/server/harvest-api,
--      resolveId) still go through the api_ids policy.
--   2. public.hv_time_entries filters, counts and cuts the page on the entries alone, then adds
--      ids, names, assignments and rates to that page only. Same signature and columns as 0052.
--   3. The other hv_* functions use app.hv_id in place of the api_ids joins.

create function app.hv_id(p_ws uuid, p_kind text, p_ref uuid, p_ref2 uuid default null) returns bigint
  language sql stable security definer set search_path = ''
as $$
  select i.int_id from public.api_ids i
   where i.workspace_id = p_ws and i.kind = p_kind and i.ref = p_ref
     and i.ref2 = coalesce(p_ref2, '00000000-0000-0000-0000-000000000000'::uuid)
$$;

create function app.hv_touched(p_ws uuid, p_kind text, p_ref uuid, p_ref2 uuid default null) returns timestamptz
  language sql stable security definer set search_path = ''
as $$
  select i.updated_at from public.api_ids i
   where i.workspace_id = p_ws and i.kind = p_kind and i.ref = p_ref
     and i.ref2 = coalesce(p_ref2, '00000000-0000-0000-0000-000000000000'::uuid)
$$;

revoke execute on function app.hv_id(uuid, text, uuid, uuid), app.hv_touched(uuid, text, uuid, uuid) from public;
grant execute on function app.hv_id(uuid, text, uuid, uuid), app.hv_touched(uuid, text, uuid, uuid) to authenticated;

create index if not exists time_entries_ws_date_idx on public.time_entries (workspace_id, entry_date desc, created_at desc);

create or replace function public.hv_users(p_ws uuid)
  returns table (
    id uuid, int_id bigint, name text, email text, role public.member_role, weekly_capacity_minutes int,
    is_active boolean, avatar_url text, default_rate_cents int, team_names text[], created_at timestamptz, updated_at timestamptz
  )
  language sql stable security invoker set search_path = ''
as $$
  select m.id, app.hv_id(p_ws, 'user', m.id), m.name, m.email::text, m.role, m.weekly_capacity_minutes, m.archived_at is null, m.avatar_url,
         (select r.cents from public.member_rates r
           where r.member_id = m.id and r.kind = 'billable' and r.effective_from <= current_date
           order by r.effective_from desc limit 1),
         coalesce((select array_agg(t.name order by t.name) from public.team_members tm join public.teams t on t.id = tm.team_id
                    where tm.member_id = m.id and t.archived_at is null), '{}'),
         m.created_at, coalesce(app.hv_touched(p_ws, 'user', m.id), m.created_at)
    from public.members m
   where m.workspace_id = p_ws and m.removed_at is null
$$;

create or replace function public.hv_billable_rates(p_ws uuid, p_member uuid)
  returns table (id uuid, int_id bigint, cents int, start_date date, end_date date, created_at timestamptz, updated_at timestamptz)
  language sql stable security invoker set search_path = ''
as $$
  select r.id, app.hv_id(p_ws, 'billable_rate', r.id), r.cents, r.effective_from,
         (lead(r.effective_from) over (order by r.effective_from) - 1),
         r.created_at, coalesce(app.hv_touched(p_ws, 'billable_rate', r.id), r.created_at)
    from public.member_rates r
   where r.workspace_id = p_ws and r.member_id = p_member and r.kind = 'billable'
   order by r.effective_from
$$;

create or replace function public.hv_clients(p_ws uuid)
  returns table (id uuid, int_id bigint, name text, is_active boolean, created_at timestamptz, updated_at timestamptz)
  language sql stable security invoker set search_path = ''
as $$
  select c.id, app.hv_id(p_ws, 'client', c.id), c.name, c.archived_at is null, c.created_at, coalesce(app.hv_touched(p_ws, 'client', c.id), c.created_at)
    from public.clients c
   where c.workspace_id = p_ws
$$;

create or replace function public.hv_projects(p_ws uuid)
  returns table (
    id uuid, int_id bigint, name text, type public.project_type, client_id uuid, client_int bigint, client_name text,
    is_active boolean, open_to_all boolean, starts_on date, ends_on date,
    budget_minutes int, budget_monthly boolean, rollover_months smallint,
    fee_cents bigint, rate_cents int, monthly_fee_cents bigint, can_see_money boolean,
    caller_assigned boolean, caller_manages boolean,
    created_at timestamptz, updated_at timestamptz
  )
  language sql stable security invoker set search_path = ''
as $$
  with me as (select app.member_in(p_ws) as id)
  select p.id, app.hv_id(p_ws, 'project', p.id), p.name, p.type, p.client_id, app.hv_id(p_ws, 'client', c.id), c.name,
         p.archived_at is null, p.open_to_all, p.starts_on, p.ends_on,
         b.budget_minutes, coalesce(b.monthly, false), b.rollover_months,
         money.fee_cents, money.rate_cents, money.monthly_fee_cents, app.can_edit_project(p.workspace_id, p.id),
         exists (select 1 from public.project_members pm where pm.project_id = p.id and pm.member_id = (select id from me)),
         exists (select 1 from public.project_members pm where pm.project_id = p.id and pm.member_id = (select id from me) and pm.is_manager),
         p.created_at, coalesce(app.hv_touched(p_ws, 'project', p.id), p.created_at)
    from public.projects p
    join public.clients c on c.id = p.client_id
    left join lateral app.hv_project_budget(p.id) b on true
    left join lateral app.hv_project_money(p.id) money on true
   where p.workspace_id = p_ws
$$;

create or replace function public.hv_tasks(p_ws uuid)
  returns table (id uuid, int_id bigint, name text, billable_default boolean, is_default boolean, is_active boolean, created_at timestamptz, updated_at timestamptz)
  language sql stable security invoker set search_path = ''
as $$
  select t.id, app.hv_id(p_ws, 'task', t.id), t.name, t.billable_default, t.add_to_new_projects or t.is_standard, t.archived_at is null,
         t.created_at, coalesce(app.hv_touched(p_ws, 'task', t.id), t.created_at)
    from public.tasks t
   where t.workspace_id = p_ws
$$;

create or replace function public.hv_task_assignments(p_ws uuid)
  returns table (
    project_id uuid, task_id uuid, int_id bigint, project_int bigint, project_name text, task_int bigint, task_name text,
    is_active boolean, billable boolean, hourly_rate_cents int, created_at timestamptz, updated_at timestamptz
  )
  language sql stable security invoker set search_path = ''
as $$
  select pt.project_id, pt.task_id, app.hv_id(p_ws, 'task_assignment', pt.project_id, pt.task_id),
         app.hv_id(p_ws, 'project', p.id), p.name, app.hv_id(p_ws, 'task', t.id), t.name,
         t.archived_at is null and p.archived_at is null, coalesce(pt.billable, t.billable_default),
         (select money.rate_cents from app.hv_project_money(p.id) money),
         pt.created_at, coalesce(app.hv_touched(p_ws, 'task_assignment', pt.project_id, pt.task_id), pt.created_at)
    from public.project_tasks pt
    join public.projects p on p.id = pt.project_id
    join public.tasks t on t.id = pt.task_id
   where pt.workspace_id = p_ws
$$;

create or replace function public.hv_user_assignments(p_ws uuid)
  returns table (
    project_id uuid, member_id uuid, int_id bigint, project_int bigint, project_name text, client_int bigint, client_name text,
    user_int bigint, user_name text, is_active boolean, is_project_manager boolean, has_own_rate boolean, hourly_rate_cents int,
    created_at timestamptz, updated_at timestamptz
  )
  language sql stable security invoker set search_path = ''
as $$
  select pm.project_id, pm.member_id, app.hv_id(p_ws, 'user_assignment', pm.project_id, pm.member_id),
         app.hv_id(p_ws, 'project', p.id), p.name, app.hv_id(p_ws, 'client', c.id), c.name,
         app.hv_id(p_ws, 'user', m.id), coalesce(nullif(m.name, ''), 'Person'),
         p.archived_at is null and m.archived_at is null, pm.is_manager,
         exists (select 1 from public.project_member_rates r where r.project_id = pm.project_id and r.member_id = pm.member_id),
         app.hv_assignment_rate(pm.project_id, pm.member_id),
         pm.created_at, coalesce(app.hv_touched(p_ws, 'user_assignment', pm.project_id, pm.member_id), pm.created_at)
    from public.project_members pm
    join public.projects p on p.id = pm.project_id
    join public.clients c on c.id = p.client_id
    join public.members m on m.id = pm.member_id
   where pm.workspace_id = p_ws and m.removed_at is null
$$;

create or replace function public.hv_roles(p_ws uuid)
  returns table (id uuid, int_id bigint, name text, user_ints bigint[], is_active boolean, created_at timestamptz, updated_at timestamptz)
  language sql stable security invoker set search_path = ''
as $$
  select t.id, app.hv_id(p_ws, 'role', t.id), t.name,
         coalesce((select array_agg(u.i order by u.i) from (select app.hv_id(p_ws, 'user', tm.member_id) as i from public.team_members tm where tm.team_id = t.id) u), '{}'),
         t.archived_at is null, t.created_at, coalesce(app.hv_touched(p_ws, 'role', t.id), t.created_at)
    from public.teams t
   where t.workspace_id = p_ws
$$;

create or replace function public.hv_time_entries(
  p_ws uuid,
  p_from date default null,
  p_to date default null,
  p_member uuid default null,
  p_client uuid default null,
  p_project uuid default null,
  p_task uuid default null,
  p_external text default null,
  p_running boolean default null,
  p_billed boolean default null,
  p_approval text default null,
  p_updated_since timestamptz default null,
  p_ref uuid default null,
  p_limit int default 2000,
  p_offset int default 0
) returns table (
  ref uuid, int_id bigint, spent_date date, member_id uuid, user_int bigint, user_name text,
  client_int bigint, client_name text, project_id uuid, project_int bigint, project_name text,
  task_id uuid, task_int bigint, task_name text,
  ua_int bigint, ua_is_manager boolean, ua_active boolean, ua_rate_cents int, ua_created_at timestamptz, ua_updated_at timestamptz,
  ta_int bigint, ta_billable boolean, ta_active boolean, ta_rate_cents int, ta_created_at timestamptz, ta_updated_at timestamptz,
  minutes int, note text, starts_at timestamptz, ends_at timestamptz, billable boolean, is_locked boolean,
  asana_task_gid text, asana_task_name text, is_running boolean, timer_started_at timestamptz,
  budgeted boolean, billable_rate_cents int, created_at timestamptz, updated_at timestamptz, total_count bigint
)
  language sql stable security invoker set search_path = ''
as $$
  with tz as (select w.timezone from public.workspaces w where w.id = p_ws),
  base as (
    select e.id as ref, e.entry_date as spent_date, e.member_id, e.project_id, e.task_id, e.minutes, e.note,
           e.starts_at, e.ends_at, e.billable, e.asana_task_gid, e.asana_task_name, false as is_running,
           null::timestamptz as timer_started_at, e.created_at, e.updated_at
      from public.time_entries e
     where e.workspace_id = p_ws
       and (p_running is null or p_running = false)
       and (p_ref is null or e.id = p_ref)
       and (p_from is null or e.entry_date >= p_from)
       and (p_to is null or e.entry_date <= p_to)
       and (p_member is null or e.member_id = p_member)
       and (p_project is null or e.project_id = p_project)
       and (p_task is null or e.task_id = p_task)
       and (p_external is null or e.asana_task_gid = p_external)
       and (p_updated_since is null or e.updated_at >= p_updated_since)
       and (p_client is null or exists (select 1 from public.projects px where px.id = e.project_id and px.client_id = p_client))
    union all
    select t.api_ref, (t.started_at at time zone (select timezone from tz))::date, t.member_id, t.project_id, t.task_id,
           null::int, t.note, t.started_at, null, coalesce(pt.billable, tk.billable_default), t.asana_task_gid, t.asana_task_name,
           true, t.started_at, t.created_at, coalesce(app.hv_touched(p_ws, 'time_entry', t.api_ref), t.created_at)
      from public.timers t
      join public.tasks tk on tk.id = t.task_id
      left join public.project_tasks pt on pt.project_id = t.project_id and pt.task_id = t.task_id
     where t.workspace_id = p_ws
       and (p_running is null or p_running = true)
       and (p_ref is null or t.api_ref = p_ref)
       and (p_member is null or t.member_id = p_member)
       and (p_project is null or t.project_id = p_project)
       and (p_task is null or t.task_id = p_task)
       and (p_external is null or t.asana_task_gid = p_external)
       and (p_updated_since is null or coalesce(app.hv_touched(p_ws, 'time_entry', t.api_ref), t.created_at) >= p_updated_since)
       and (p_client is null or exists (select 1 from public.projects px where px.id = t.project_id and px.client_id = p_client))
  ),
  matching as (
    -- Nothing is billed or approved here: is_billed=true and approval_status other than
    -- unsubmitted match no entry.
    select b.* from base b
     where (p_billed is null or p_billed = false)
       and (p_approval is null or p_approval = 'unsubmitted')
  ),
  paged as (
    select m.*, count(*) over () as total_count
      from matching m
     order by m.spent_date desc, m.created_at desc, m.ref desc
     limit greatest(least(p_limit, 2000), 0) offset greatest(p_offset, 0)
  )
  select s.ref, app.hv_id(p_ws, 'time_entry', s.ref), s.spent_date, s.member_id,
         app.hv_id(p_ws, 'user', s.member_id), coalesce(nullif(mb.name, ''), 'Person'),
         app.hv_id(p_ws, 'client', p.client_id), c.name, s.project_id, app.hv_id(p_ws, 'project', s.project_id), p.name,
         s.task_id, app.hv_id(p_ws, 'task', s.task_id), tk.name,
         case when pm.project_id is null then null else app.hv_id(p_ws, 'user_assignment', s.project_id, s.member_id) end,
         pm.is_manager, (pm.project_id is not null and mb.archived_at is null),
         case when pm.project_id is null then null else app.hv_assignment_rate(s.project_id, s.member_id) end,
         pm.created_at, case when pm.project_id is null then null else app.hv_touched(p_ws, 'user_assignment', s.project_id, s.member_id) end,
         case when pt.project_id is null then null else app.hv_id(p_ws, 'task_assignment', s.project_id, s.task_id) end,
         coalesce(pt.billable, tk.billable_default), (tk.archived_at is null),
         case when pt.project_id is null then null else (select money.rate_cents from app.hv_project_money(s.project_id) money) end,
         pt.created_at, case when pt.project_id is null then null else app.hv_touched(p_ws, 'task_assignment', s.project_id, s.task_id) end,
         s.minutes, s.note, s.starts_at, s.ends_at, s.billable, app.hv_month_locked(p_ws, s.spent_date),
         s.asana_task_gid, s.asana_task_name, s.is_running, s.timer_started_at,
         coalesce((select b.budget_minutes is not null from app.hv_project_budget(s.project_id) b), false),
         case when s.is_running then null else app.hv_entry_rate(s.ref) end,
         s.created_at, s.updated_at, s.total_count
    from paged s
    join public.members mb on mb.id = s.member_id
    join public.projects p on p.id = s.project_id
    join public.clients c on c.id = p.client_id
    join public.tasks tk on tk.id = s.task_id
    left join public.project_members pm on pm.project_id = s.project_id and pm.member_id = s.member_id
    left join public.project_tasks pt on pt.project_id = s.project_id and pt.task_id = s.task_id
   order by s.spent_date desc, s.created_at desc, s.ref desc
$$;

create or replace function public.hv_time_report(p_ws uuid, p_from date, p_to date, p_group text)
  returns table (
    key_id uuid, key_int bigint, key_name text, client_int bigint, client_name text,
    minutes bigint, billable_minutes bigint, billable_cent_minutes numeric, money_hidden boolean
  )
  language sql stable security invoker set search_path = ''
as $$
  with e as (
    select x.id, x.project_id, x.task_id, x.member_id, x.minutes, x.billable, p.client_id
      from public.time_entries x
      join public.projects p on p.id = x.project_id
     where x.workspace_id = p_ws and x.entry_date between p_from and p_to
  ),
  -- Money once per project: the rule depends on the project, not the entry.
  sees as (select pid as project_id, app.can_edit_project(p_ws, pid) as ok from (select distinct project_id as pid from e) d),
  k as (
    select case p_group when 'clients' then e.client_id when 'projects' then e.project_id when 'tasks' then e.task_id else e.member_id end as key_id,
           e.*, s.ok as sees_money
      from e join sees s on s.project_id = e.project_id
  ),
  g as (
    select k.key_id, min(k.client_id::text)::uuid as client_id,
           sum(k.minutes)::bigint as minutes,
           (sum(k.minutes) filter (where k.billable))::bigint as billable_minutes,
           sum(k.minutes::numeric * coalesce(case when k.sees_money then app.hv_entry_rate(k.id) end, 0))
             filter (where k.billable) as cent_minutes,
           bool_or(not k.sees_money) as hidden
      from k group by k.key_id
  )
  select g.key_id,
         app.hv_id(p_ws, case p_group when 'clients' then 'client' when 'projects' then 'project' when 'tasks' then 'task' else 'user' end, g.key_id),
         case p_group
           when 'clients' then (select c.name from public.clients c where c.id = g.key_id)
           when 'projects' then (select p.name from public.projects p where p.id = g.key_id)
           when 'tasks' then (select t.name from public.tasks t where t.id = g.key_id)
           else (select coalesce(nullif(m.name, ''), 'Person') from public.members m where m.id = g.key_id)
         end,
         case when p_group = 'projects' then app.hv_id(p_ws, 'client', g.client_id) end,
         case when p_group = 'projects' then (select c.name from public.clients c where c.id = g.client_id) end,
         g.minutes, g.billable_minutes, g.cent_minutes, g.hidden
    from g
$$;
