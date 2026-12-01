-- Entry triggers: billable default, month lock, rate snapshot and rate recalculation.
--
-- Billable rate for an entry, first match wins:
--   project_member_rates (this person on this project), then project_rates (the project),
--   then the newest member_rates 'billable' row with effective_from <= entry_date, then 0.
--   A non-billable entry stores 0.
-- Cost rate: the newest member_rates 'cost' row with effective_from <= entry_date, else 0.

-- True when the workspace has closed the month that contains d.
create function app.month_is_locked(ws uuid, d date) returns boolean
  language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.month_locks l
    where l.workspace_id = ws and l.month = date_trunc('month', d)::date
  )
$$;

-- Recomputes time_entry_money for the entries that match every non-null filter,
-- skipping entries in locked months.
create function app.refresh_entry_money(
  ws uuid,
  entry uuid default null,
  member uuid default null,
  project uuid default null,
  from_date date default null
) returns void
  language sql volatile security definer set search_path = ''
as $$
  insert into public.time_entry_money (entry_id, workspace_id, billable_rate_cents, cost_rate_cents)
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
    ) else 0 end,
    coalesce(
      (select r.cents from public.member_rates r
        where r.member_id = e.member_id and r.kind = 'cost' and r.effective_from <= e.entry_date
        order by r.effective_from desc limit 1),
      0
    )
  from public.time_entries e
  left join public.project_member_rates pmr
    on pmr.project_id = e.project_id and pmr.member_id = e.member_id
  left join public.project_rates pr on pr.project_id = e.project_id
  where e.workspace_id = ws
    and (entry is null or e.id = entry)
    and (member is null or e.member_id = member)
    and (project is null or e.project_id = project)
    and (from_date is null or e.entry_date >= from_date)
    and not app.month_is_locked(e.workspace_id, e.entry_date)
  on conflict (entry_id) do update set
    workspace_id = excluded.workspace_id,
    billable_rate_cents = excluded.billable_rate_cents,
    cost_rate_cents = excluded.cost_rate_cents
$$;

-- Recomputes the money of a person's entries (all people when member is null) on or after
-- from_date (all dates when null), on one project when project is set, in unlocked months only.
create function app.recalc_rates(ws uuid, member uuid, from_date date, project uuid default null)
  returns void
  language sql volatile security definer set search_path = ''
as $$
  select app.refresh_entry_money(ws, null, member, project, from_date)
$$;

-- before insert or update: fill billable from the project's task list, stamp updated_at.
create function app.default_entry_fields() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if new.billable is null then
    select case
      when p.type in ('internal', 'time_off') then false
      else coalesce(pt.billable, t.billable_default, true)
    end
    into new.billable
    from public.projects p
    left join public.project_tasks pt on pt.project_id = p.id and pt.task_id = new.task_id
    left join public.tasks t on t.id = new.task_id
    where p.id = new.project_id;
    new.billable := coalesce(new.billable, true);
  end if;
  if tg_op = 'UPDATE' then
    new.updated_at := now();
  end if;
  return new;
end
$$;

-- before insert, update or delete: refuse any change that touches a locked month.
create function app.block_locked_month() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') and app.month_is_locked(old.workspace_id, old.entry_date) then
    raise exception using message = 'month_locked', detail = 'This month is closed.';
  end if;
  if tg_op in ('INSERT', 'UPDATE') and app.month_is_locked(new.workspace_id, new.entry_date) then
    raise exception using message = 'month_locked', detail = 'This month is closed.';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end
$$;

-- after insert or update: store the rates that apply on the entry's date.
create function app.set_entry_money() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  perform app.refresh_entry_money(new.workspace_id, new.id);
  return null;
end
$$;

-- after a member_rates change: recompute that person's entries from the effective date.
create function app.member_rates_changed() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then
    perform app.recalc_rates(old.workspace_id, old.member_id, old.effective_from);
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    perform app.recalc_rates(new.workspace_id, new.member_id, new.effective_from);
  end if;
  return null;
end
$$;

-- after a project_rates change: recompute the project's entries.
create function app.project_rates_changed() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then
    perform app.recalc_rates(old.workspace_id, null, null, old.project_id);
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    perform app.recalc_rates(new.workspace_id, null, null, new.project_id);
  end if;
  return null;
end
$$;

-- after a project_member_rates change: recompute that person's entries on the project.
create function app.project_member_rates_changed() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then
    perform app.recalc_rates(old.workspace_id, old.member_id, null, old.project_id);
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    perform app.recalc_rates(new.workspace_id, new.member_id, null, new.project_id);
  end if;
  return null;
end
$$;

-- after a month_locks delete: record who reopened the month.
create function app.log_month_reopened() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.audit_log (workspace_id, actor_member_id, action, entity, detail)
  values (
    old.workspace_id,
    app.member_in(old.workspace_id),
    'month_reopened',
    'month_locks',
    jsonb_build_object('month', old.month, 'user_id', auth.uid())
  );
  return null;
end
$$;

revoke execute on all functions in schema app from public;
grant execute on function
  app.role_in(uuid), app.member_in(uuid), app.manages_project(uuid), app.can_log_to(uuid)
to authenticated, service_role;
grant execute on function app.recalc_rates(uuid, uuid, date, uuid) to service_role;

create trigger time_entries_block_locked_month
  before insert or update or delete on public.time_entries
  for each row execute function app.block_locked_month();

create trigger time_entries_default_fields
  before insert or update on public.time_entries
  for each row execute function app.default_entry_fields();

create trigger time_entries_set_money
  after insert or update on public.time_entries
  for each row execute function app.set_entry_money();

create trigger member_rates_recalc
  after insert or update or delete on public.member_rates
  for each row execute function app.member_rates_changed();

create trigger project_rates_recalc
  after insert or update or delete on public.project_rates
  for each row execute function app.project_rates_changed();

create trigger project_member_rates_recalc
  after insert or update or delete on public.project_member_rates
  for each row execute function app.project_member_rates_changed();

create trigger month_locks_log_reopen
  after delete on public.month_locks
  for each row execute function app.log_month_reopened();
