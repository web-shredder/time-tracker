-- Project budgets: a fixed-fee or hourly project's hours budget judged the way a retainer's
-- monthly hours are.
--
-- 1. projects.budget_minutes_source: 'set' (a person typed the hours budget) or 'estimated' (a
--    person accepted the estimate from the fee and a rate, src/domain/projects/budget.ts). Null
--    exactly when budget_minutes is null; a budget written without a source counts as 'set'.
--    budget_cents stays the total fee (fixed fee) or the cap (hourly).
-- 2. project_budget_changes: one row each time a project's hours budget, its source, the fee or
--    cap, or the start or end date changes (and one when a project is created with any of them),
--    written by a trigger, so a change of scope stays visible ("Budget raised from 80 to 110
--    hours on March 3"). public.set_project_budget writes the budget with a note in the same
--    transaction. Read: owner, admin, and a manager of the project (it holds the fee). Nobody
--    writes it directly. Existing budgets get one row dated today.
-- 3. workspace_rate_settings.estimate_rate_cents: "Standard hourly rate for estimates", the last
--    rate the estimate falls back to. Its own table because every member reads workspaces and a
--    member sees no rates. Read: owner, admin, manager. Write: owner and admin.
-- 4. public.report_project_budgets(ws, today): each active fixed-fee and hourly project the caller
--    may report on, with its budget, dates and minutes by month (minutes, billable minutes, billable
--    cent-minutes, cost cent-minutes and the billed amount), minutes in the last 28 days and the
--    first and last entry dates. Owner and admin: every project; a manager: the projects they
--    manage; a member: nothing. Fee figures for owner, admin and managing manager; cost for an
--    owner only (null for everyone else, as in 0012). The formulas are in
--    src/domain/reports/projects.ts.
-- 5. Notices (0015): kinds project_budget_80, project_over_budget and project_end_date. They have no
--    contract, so notices.contract_id becomes nullable, and notices.budget_minutes records the
--    budget a budget notice was about. public.run_project_budget_notices creates them in the daily
--    job: 80 percent and 100 percent of the hours budget once each per project, again only after
--    the budget is raised above the budget of the last one; the end date notice 7 days before the
--    end date, once per end date. Recipients: owners, admins and the project's managers. In the
--    bell always; emailed only when workspaces.notice_budget_email is on (default off). A raised
--    budget resolves the budget notices it no longer matches, and a moved end date the end date
--    notice.

----------------------------------------------------------------------------------------------
-- 1. The source of the hours budget
----------------------------------------------------------------------------------------------

alter table public.projects
  add column budget_minutes_source text check (budget_minutes_source in ('set', 'estimated'));

update public.projects set budget_minutes_source = 'set' where budget_minutes is not null;

alter table public.projects
  add constraint projects_budget_source_present check ((budget_minutes is null) = (budget_minutes_source is null));

create function app.normalize_budget_source() returns trigger
  language plpgsql set search_path = ''
as $$
begin
  if new.budget_minutes is null then
    new.budget_minutes_source := null;
  elsif new.budget_minutes_source is null then
    new.budget_minutes_source := 'set';
  end if;
  return new;
end
$$;
revoke execute on function app.normalize_budget_source() from public;

create trigger projects_budget_source
  before insert or update of budget_minutes, budget_minutes_source on public.projects
  for each row execute function app.normalize_budget_source();

----------------------------------------------------------------------------------------------
-- 2. Budget change history
----------------------------------------------------------------------------------------------

create table public.project_budget_changes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  project_id uuid not null,
  changed_at timestamptz not null default now(),
  -- The member who made the change; null for an import, a job or a removed person.
  changed_by uuid,
  budget_minutes int,
  budget_minutes_source text,
  budget_cents bigint,
  starts_on date,
  ends_on date,
  note text not null default '' check (length(note) <= 500),
  foreign key (workspace_id, project_id) references public.projects (workspace_id, id) on delete cascade,
  foreign key (workspace_id, changed_by) references public.members (workspace_id, id) on delete set null (changed_by)
);
create index project_budget_changes_project_idx on public.project_budget_changes (project_id, changed_at);
create index project_budget_changes_workspace_idx on public.project_budget_changes (workspace_id);

create trigger block_workspace_move before update of workspace_id on public.project_budget_changes
  for each row execute function app.block_workspace_move();
create trigger block_pending_deletion before insert or update or delete on public.project_budget_changes
  for each row execute function app.block_pending_deletion();

alter table public.project_budget_changes enable row level security;
revoke all on public.project_budget_changes from anon, authenticated;
grant select on public.project_budget_changes to authenticated;
grant all on public.project_budget_changes to service_role;

create policy project_budget_changes_select on public.project_budget_changes for select to authenticated
  using (
    app.role_in(workspace_id) in ('owner', 'admin')
    or (app.role_in(workspace_id) = 'manager' and app.manages_project(project_id))
  );

-- after insert or update on projects: a history row when a budget field changes. The note comes
-- from public.set_project_budget (app.budget_note, local to its transaction).
create function app.record_budget_change() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.budget_minutes is null and new.budget_cents is null and new.starts_on is null and new.ends_on is null then
      return null;
    end if;
  elsif new.budget_minutes is not distinct from old.budget_minutes
    and new.budget_minutes_source is not distinct from old.budget_minutes_source
    and new.budget_cents is not distinct from old.budget_cents
    and new.starts_on is not distinct from old.starts_on
    and new.ends_on is not distinct from old.ends_on then
    return null;
  end if;

  insert into public.project_budget_changes (
    workspace_id, project_id, changed_by, budget_minutes, budget_minutes_source, budget_cents, starts_on, ends_on, note
  ) values (
    new.workspace_id, new.id,
    case when auth.uid() is null then null else app.member_in(new.workspace_id) end,
    new.budget_minutes, new.budget_minutes_source, new.budget_cents, new.starts_on, new.ends_on,
    left(coalesce(nullif(current_setting('app.budget_note', true), ''), ''), 500)
  );

  if tg_op = 'UPDATE' then
    -- A raised budget: the budget notices about a smaller budget no longer apply.
    if new.budget_minutes is distinct from old.budget_minutes then
      update public.notices n set resolved_at = now()
      where n.project_id = new.id and n.resolved_at is null
        and n.kind in ('project_budget_80', 'project_over_budget')
        and (new.budget_minutes is null or n.budget_minutes < new.budget_minutes);
    end if;
    -- A moved or removed end date: the end date notice no longer applies.
    if new.ends_on is distinct from old.ends_on then
      update public.notices n set resolved_at = now()
      where n.project_id = new.id and n.resolved_at is null
        and n.kind = 'project_end_date' and n.due_on is distinct from new.ends_on;
    end if;
  end if;
  return null;
end
$$;
revoke execute on function app.record_budget_change() from public;

create trigger projects_record_budget_change
  after insert or update of budget_minutes, budget_minutes_source, budget_cents, starts_on, ends_on on public.projects
  for each row execute function app.record_budget_change();

-- Existing budgets: one row dated today, with no person.
insert into public.project_budget_changes (workspace_id, project_id, budget_minutes, budget_minutes_source, budget_cents, starts_on, ends_on, note)
select p.workspace_id, p.id, p.budget_minutes, p.budget_minutes_source, p.budget_cents, p.starts_on, p.ends_on, 'Budget when history started'
from public.projects p
where p.type in ('fixed_fee', 'hourly')
  and (p.budget_minutes is not null or p.budget_cents is not null or p.starts_on is not null or p.ends_on is not null);

-- Writes a project's hours budget, its source, the fee or cap and the dates, with a note for the
-- history. Security invoker: the projects_update policy decides (owner, admin, managing manager).
-- Returns false when the caller may not change the project.
create function public.set_project_budget(
  p_project uuid,
  p_budget_minutes int,
  p_source text,
  p_budget_cents bigint,
  p_starts_on date,
  p_ends_on date,
  p_note text default ''
) returns boolean
  language plpgsql volatile security invoker set search_path = ''
as $$
declare
  v_type public.project_type;
  v_count int;
begin
  if p_source is not null and p_source not in ('set', 'estimated') then
    raise exception 'Choose whether the hours budget is set or estimated.' using errcode = '22023';
  end if;
  if length(coalesce(p_note, '')) > 500 then
    raise exception 'Keep the note under 500 characters.' using errcode = '22023';
  end if;
  select p.type into v_type from public.projects p where p.id = p_project;
  if v_type is null then
    return false;
  end if;
  if v_type not in ('fixed_fee', 'hourly') then
    raise exception 'Only fixed-fee and hourly projects have a budget.' using errcode = '22023';
  end if;
  perform set_config('app.budget_note', coalesce(p_note, ''), true);
  update public.projects p
  set budget_minutes = p_budget_minutes,
      budget_minutes_source = case when p_budget_minutes is null then null else coalesce(p_source, 'set') end,
      budget_cents = p_budget_cents,
      starts_on = p_starts_on,
      ends_on = p_ends_on
  where p.id = p_project;
  get diagnostics v_count = row_count;
  perform set_config('app.budget_note', '', true);
  return v_count > 0;
end
$$;
revoke execute on function public.set_project_budget(uuid, int, text, bigint, date, date, text) from public, anon;
grant execute on function public.set_project_budget(uuid, int, text, bigint, date, date, text) to authenticated;

----------------------------------------------------------------------------------------------
-- 3. Standard hourly rate for estimates
----------------------------------------------------------------------------------------------

create table public.workspace_rate_settings (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  estimate_rate_cents int check (estimate_rate_cents between 0 and 10000000),
  updated_at timestamptz not null default now()
);

create trigger block_workspace_move before update of workspace_id on public.workspace_rate_settings
  for each row execute function app.block_workspace_move();
create trigger block_pending_deletion before insert or update or delete on public.workspace_rate_settings
  for each row execute function app.block_pending_deletion();

alter table public.workspace_rate_settings enable row level security;
revoke all on public.workspace_rate_settings from anon, authenticated;
grant select, insert, delete on public.workspace_rate_settings to authenticated;
grant update (estimate_rate_cents, updated_at) on public.workspace_rate_settings to authenticated;
grant all on public.workspace_rate_settings to service_role;

create policy workspace_rate_settings_select on public.workspace_rate_settings for select to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin', 'manager'));
create policy workspace_rate_settings_insert on public.workspace_rate_settings for insert to authenticated
  with check (app.role_in(workspace_id) in ('owner', 'admin'));
create policy workspace_rate_settings_update on public.workspace_rate_settings for update to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin'))
  with check (app.role_in(workspace_id) in ('owner', 'admin'));
create policy workspace_rate_settings_delete on public.workspace_rate_settings for delete to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin'));

----------------------------------------------------------------------------------------------
-- 4. The Projects report
----------------------------------------------------------------------------------------------

create function public.report_project_budgets(p_ws uuid, p_today date)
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
    -- [{month, minutes, billable_minutes, billable_cent_minutes, cost_cent_minutes, billed_cents}],
    -- oldest first: every month with time or a billed amount, up to p_today.
    months jsonb
  )
  language plpgsql stable security definer set search_path = ''
as $$
declare
  v_role public.member_role := app.role_in(p_ws);
begin
  if v_role is null or v_role = 'member' or p_today is null then
    return;
  end if;
  return query
  with proj as (
    select p.id, p.name, p.type, p.client_id, c.name as client_name,
      p.budget_minutes, p.budget_minutes_source, p.budget_cents, p.starts_on, p.ends_on
    from public.projects p
    join public.clients c on c.id = p.client_id
    where p.workspace_id = p_ws
      and p.type in ('fixed_fee', 'hourly')
      and p.archived_at is null
      and (v_role in ('owner', 'admin') or app.manages_project(p.id))
  ),
  ent as (
    select e.project_id, app.month_of(e.entry_date) as month, e.entry_date, e.minutes, e.billable,
      coalesce(tm.billable_rate_cents, 0) as rate, coalesce(tc.cost_rate_cents, 0) as cost
    from public.time_entries e
    left join public.time_entry_money tm on tm.entry_id = e.id
    left join public.time_entry_costs tc on tc.entry_id = e.id
    where e.workspace_id = p_ws
      and e.project_id in (select proj.id from proj)
      and e.entry_date <= p_today
  ),
  by_month as (
    select ent.project_id, ent.month,
      sum(ent.minutes)::bigint as minutes,
      coalesce(sum(ent.minutes) filter (where ent.billable), 0)::bigint as billable_minutes,
      coalesce(sum(ent.minutes::bigint * ent.rate) filter (where ent.billable), 0)::bigint as billable_cent_minutes,
      sum(ent.minutes::bigint * ent.cost)::bigint as cost_cent_minutes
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
          'cost_cent_minutes', case when v_role = 'owner' then coalesce(m.cost_cent_minutes, 0) end,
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
  order by lower(proj.client_name), lower(proj.name), proj.id;
end
$$;
revoke execute on function public.report_project_budgets(uuid, date) from public, anon;
grant execute on function public.report_project_budgets(uuid, date) to authenticated, service_role;

----------------------------------------------------------------------------------------------
-- 5. Budget and end date notices
----------------------------------------------------------------------------------------------

alter table public.workspaces add column notice_budget_email boolean not null default false;

alter table public.notices alter column contract_id drop not null;
alter table public.notices drop constraint notices_kind_check;
alter table public.notices
  add constraint notices_kind_check check (
    kind in (
      'contract_notice_deadline', 'contract_ending', 'contract_expired', 'contract_auto_renewed',
      'project_budget_80', 'project_over_budget', 'project_end_date'
    )
  ),
  add column budget_minutes int,
  add constraint notices_contract_kinds check ((kind like 'contract\_%') = (contract_id is not null));

create unique index notices_project_budget_key on public.notices (project_id, kind, budget_minutes)
  where kind in ('project_budget_80', 'project_over_budget');
create unique index notices_project_end_key on public.notices (project_id, kind, due_on)
  where kind = 'project_end_date';

-- Owners, admins and the project's managers, active only.
create function app.project_notice_recipients(p_project uuid) returns setof uuid
  language sql stable security definer set search_path = ''
as $$
  select m.id
  from public.projects p
  join public.members m on m.workspace_id = p.workspace_id and m.archived_at is null
  where p.id = p_project
    and (
      m.role in ('owner', 'admin')
      or exists (
        select 1 from public.project_members pm
        where pm.project_id = p.id and pm.member_id = m.id and pm.is_manager
      )
    )
$$;
revoke execute on function app.project_notice_recipients(uuid) from public;
grant execute on function app.project_notice_recipients(uuid) to service_role;

-- Hours as the notices write them: 4950 minutes is "82.5", 4800 is "80".
create function app.hours_text(p_minutes bigint) returns text
  language sql immutable set search_path = ''
as $$
  select trim(trailing '.' from trim(trailing '0' from to_char(round(p_minutes / 60.0, 2), 'FM999999990.00')))
$$;
revoke execute on function app.hours_text(bigint) from public;

-- The daily job's budget and end date notices for one workspace on p_today. Returns one row per
-- notice created, in the shape of run_contract_notices (contract_id is null). Idempotent: a rerun
-- on the same day, or any later day, creates nothing new until a budget is raised and passed
-- again or an end date moves.
create function public.run_project_budget_notices(p_ws uuid, p_today date default null, p_dry_run boolean default false)
  returns table (action text, contract_id uuid, project_id uuid, notice_id uuid, kind text, milestone int, due_on date, title text, recipients int)
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  w record;
  p record;
  v_today date;
  v_kind text;
  v_title text;
  v_body text;
  v_due date;
  v_notice uuid;
  v_count int;
  v_email text;
begin
  select * into w from public.workspaces where id = p_ws;
  if not found then
    raise exception 'No workspace %', p_ws using errcode = '22023';
  end if;
  v_today := coalesce(p_today, (now() at time zone w.timezone)::date);
  v_email := case when w.notice_budget_email then null else 'skipped' end;

  for p in
    select pr.id, pr.name, c.name as client_name, pr.budget_minutes, pr.ends_on,
      coalesce((select sum(e.minutes) from public.time_entries e
                where e.project_id = pr.id and e.entry_date <= v_today), 0)::bigint as used
    from public.projects pr
    join public.clients c on c.id = pr.client_id
    where pr.workspace_id = p_ws and pr.type in ('fixed_fee', 'hourly') and pr.archived_at is null
    order by pr.id
  loop
    foreach v_kind in array array['project_over_budget', 'project_budget_80', 'project_end_date'] loop
      v_title := null;
      if v_kind = 'project_over_budget' and p.budget_minutes > 0 and p.used > p.budget_minutes
        and not exists (
          select 1 from public.notices n
          where n.project_id = p.id and n.kind = v_kind and n.budget_minutes >= p.budget_minutes
        ) then
        v_due := v_today;
        v_title := format('Over budget: %s, %s', p.client_name, p.name);
        v_body := format('%s of %s hours used, %s over the hours budget.',
          app.hours_text(p.used), app.hours_text(p.budget_minutes), app.hours_text(p.used - p.budget_minutes));
      elsif v_kind = 'project_budget_80' and p.budget_minutes > 0
        and p.used * 100 >= p.budget_minutes::bigint * 80 and p.used <= p.budget_minutes
        and not exists (
          select 1 from public.notices n
          where n.project_id = p.id and n.kind in ('project_budget_80', 'project_over_budget')
            and n.budget_minutes >= p.budget_minutes
        ) then
        v_due := v_today;
        v_title := format('80%% of the hours budget used: %s, %s', p.client_name, p.name);
        v_body := format('%s of %s hours used, %s left.',
          app.hours_text(p.used), app.hours_text(p.budget_minutes), app.hours_text(p.budget_minutes - p.used));
      elsif v_kind = 'project_end_date' and p.ends_on is not null
        and v_today between p.ends_on - 7 and p.ends_on
        and not exists (
          select 1 from public.notices n
          where n.project_id = p.id and n.kind = v_kind and n.due_on = p.ends_on
        ) then
        v_due := p.ends_on;
        v_title := format('Ends on %s: %s, %s', app.long_date(p.ends_on), p.client_name, p.name);
        v_body := case when p.budget_minutes is null
          then format('%s hours used. No hours budget is set.', app.hours_text(p.used))
          else format('%s of %s hours used.', app.hours_text(p.used), app.hours_text(p.budget_minutes)) end;
      end if;
      continue when v_title is null;

      if p_dry_run then
        select count(*) into v_count from app.project_notice_recipients(p.id);
        return query select 'notice'::text, null::uuid, p.id, null::uuid, v_kind, 0, v_due, v_title, v_count;
        continue;
      end if;

      insert into public.notices (workspace_id, kind, milestone, project_id, contract_id, due_on, title, body, budget_minutes)
      values (p_ws, v_kind, 0, p.id, null, v_due, v_title, v_body,
        case when v_kind = 'project_end_date' then null else p.budget_minutes end)
      on conflict do nothing
      returning id into v_notice;
      continue when v_notice is null;
      insert into public.notice_reads (notice_id, member_id, workspace_id, email_status)
      select v_notice, r, p_ws, v_email from app.project_notice_recipients(p.id) r
      on conflict do nothing;
      get diagnostics v_count = row_count;
      return query select 'notice'::text, null::uuid, p.id, v_notice, v_kind, 0, v_due, v_title, v_count;
    end loop;
  end loop;
end
$$;
revoke execute on function public.run_project_budget_notices(uuid, date, boolean) from public, anon, authenticated;
grant execute on function public.run_project_budget_notices(uuid, date, boolean) to service_role;
