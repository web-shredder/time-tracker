-- Harvest import support.
--
-- clients, projects, tasks, members and time_entries already have harvest_id and
-- unique (workspace_id, harvest_id) from 0001, so the import upserts on those keys.
--
-- The import writes each entry's Harvest billable and cost rates straight into
-- time_entry_money. The entry trigger and the rate-change triggers all recompute money through
-- app.refresh_entry_money, so that function does nothing while the transaction-local setting
-- app.importing is 'on' (set with set_config('app.importing', 'on', true)). The month-lock
-- trigger is unchanged and still refuses changes in a closed month.

create or replace function app.refresh_entry_money(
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
    and coalesce(current_setting('app.importing', true), '') <> 'on'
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
