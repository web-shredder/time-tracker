-- Second fix for contract renewal links (0016), and a job that survives one bad row.
--
-- 1. The validation trigger re-checks a row's predecessor (same workspace, same project, starts
--    before the row) on insert and on every update that changes starts_on, ends_on, project_id
--    or renewed_from, and checks that a row's successors still start after it when its own
--    starts_on or project_id changes. API users (role authenticated) cannot change a contract's
--    project_id at all: a contract does not move to another project.
-- 2. Existing links where the claiming row is in another project or starts on or before its
--    predecessor are cleared.
-- 3. run_contract_notices clears any claim on a contract that is not a later row of the same
--    project before it renews it, and runs each contract's roll-forward and notices in their own
--    exception block: a failure is returned as a 'failed' row and written to audit_log
--    (contract_renewal_failed, contract_notice_failed), and the run goes on with the next one.

update public.project_contracts x set renewed_from = null
from public.project_contracts p
where x.renewed_from = p.id
  and (p.project_id <> x.project_id or p.workspace_id <> x.workspace_id or x.starts_on <= p.starts_on);

create or replace function app.check_project_contract() returns trigger
  language plpgsql security invoker set search_path = ''
as $$
declare
  v_prev record;
begin
  new.updated_at := now();
  if tg_op = 'UPDATE' and current_user = 'authenticated' then
    if new.project_id is distinct from old.project_id then
      raise exception 'A contract cannot move to another project.' using errcode = '42501';
    end if;
    if new.renewed_from is not null and new.renewed_from is distinct from old.renewed_from then
      raise exception 'The contract a renewal follows cannot be changed.' using errcode = '42501';
    end if;
  end if;

  if new.owner_member_id is not null and not exists (
    select 1 from public.members m where m.id = new.owner_member_id and m.workspace_id = new.workspace_id
  ) then
    raise exception 'Choose a responsible person from this workspace.' using errcode = 'P0001';
  end if;

  if new.renewed_from is not null and (
    tg_op = 'INSERT'
    or new.starts_on is distinct from old.starts_on
    or new.ends_on is distinct from old.ends_on
    or new.project_id is distinct from old.project_id
    or new.renewed_from is distinct from old.renewed_from
  ) then
    select c.* into v_prev from public.project_contracts c where c.id = new.renewed_from;
    if not found or v_prev.project_id <> new.project_id or v_prev.workspace_id <> new.workspace_id
       or v_prev.starts_on >= new.starts_on then
      raise exception 'A renewal follows an earlier contract of the same project.' using errcode = '42501';
    end if;
    -- An API caller renews only the project's latest contract (the Renew action).
    if current_user = 'authenticated' and (tg_op = 'INSERT' or new.renewed_from is distinct from old.renewed_from)
      and exists (
        select 1 from public.project_contracts later
        where later.project_id = new.project_id and later.id <> new.id and later.starts_on > v_prev.starts_on
      ) then
      raise exception 'Renew the current contract of this project.' using errcode = '42501';
    end if;
  end if;

  -- A row's renewals must still start after it.
  if tg_op = 'UPDATE' and (new.starts_on is distinct from old.starts_on or new.project_id is distinct from old.project_id)
    and exists (
      select 1 from public.project_contracts s
      where s.renewed_from = new.id and (s.project_id <> new.project_id or s.starts_on <= new.starts_on)
    ) then
    raise exception 'A renewal of this contract starts before it. Change the renewal first.' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from public.project_contracts c
    where c.project_id = new.project_id
      and c.id <> new.id
      and c.starts_on <= coalesce(new.ends_on, 'infinity'::date)
      and new.starts_on <= coalesce(c.ends_on, 'infinity'::date)
  ) then
    raise exception 'These dates overlap another contract on this project.' using errcode = 'P0001';
  end if;
  return new;
end
$$;

revoke execute on function app.check_project_contract() from public;

create or replace function public.run_contract_notices(p_ws uuid, p_today date default null, p_dry_run boolean default false)
  returns table (action text, contract_id uuid, project_id uuid, notice_id uuid, kind text, milestone int, due_on date, title text, recipients int)
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  w record;
  c record;
  v_today date;
  v_new uuid;
  v_start date;
  v_end date;
  v_deadline date;
  v_pick int;
  v_notice uuid;
  v_count int;
  v_renewed int;
  v_loops int;
  v_out jsonb := '[]'::jsonb;
  v_kind text;
  v_title text;
  v_body text;
  v_due date;
  v_failed uuid[] := '{}';
  v_err text;
begin
  select * into w from public.workspaces where id = p_ws;
  if not found then
    raise exception 'No workspace %', p_ws using errcode = '22023';
  end if;
  v_today := coalesce(p_today, (now() at time zone w.timezone)::date);

  begin
    -- 1. Roll 'auto' contracts forward. A contract whose end date passed renews from the day
    --    after, for renewal_term_months; repeated so a long gap catches up to today.
    v_loops := 0;
    loop
      v_loops := v_loops + 1;
      exit when v_loops > 200;
      v_renewed := 0;
      for c in
        select pc.* from public.project_contracts pc
        join public.projects p on p.id = pc.project_id and p.archived_at is null
        where pc.workspace_id = p_ws
          and pc.renewal = 'auto'
          and pc.ends_on < v_today
          and not (pc.id = any (v_failed))
          and not exists (
            select 1 from public.project_contracts later
            where later.project_id = pc.project_id and later.starts_on > pc.starts_on
          )
      loop
      begin
        v_start := c.ends_on + 1;
        -- A row that names this contract as its predecessor but is not a later row of the same
        -- project is not its renewal; clear that link so it cannot block the roll-forward.
        update public.project_contracts x set renewed_from = null
        where x.renewed_from = c.id
          and (x.project_id <> c.project_id or x.workspace_id <> c.workspace_id or x.starts_on <= c.starts_on);
        v_end := (v_start + make_interval(months => c.renewal_term_months))::date - 1;
        insert into public.project_contracts (
          workspace_id, project_id, starts_on, ends_on, renewal, renewal_term_months, notice_days,
          owner_member_id, notes, document_url, renewed_from
        ) values (
          c.workspace_id, c.project_id, v_start, v_end, 'auto', c.renewal_term_months, c.notice_days,
          c.owner_member_id, c.notes, c.document_url, c.id
        )
        on conflict on constraint project_contracts_project_id_starts_on_key do nothing
        returning id into v_new;
        if v_new is null then
          continue;
        end if;
        v_renewed := v_renewed + 1;
        v_out := v_out || jsonb_build_object(
          'action', 'renewed', 'contract_id', v_new, 'project_id', c.project_id, 'due_on', v_start,
          'title', format('Renewed from %s to %s', app.long_date(v_start), app.long_date(v_end))
        );
        -- The renewal notice, for the row that covers today.
        if w.notice_on_renewal and v_end >= v_today then
          v_title := format('Contract renewed to %s', app.long_date(v_end));
          v_body := format(
            'The contract renewed automatically for %s %s, from %s to %s.',
            c.renewal_term_months, case when c.renewal_term_months = 1 then 'month' else 'months' end,
            app.long_date(v_start), app.long_date(v_end)
          );
          insert into public.notices (workspace_id, kind, milestone, project_id, contract_id, due_on, title, body)
          values (p_ws, 'contract_auto_renewed', 0, c.project_id, v_new, v_start, v_title, v_body)
          on conflict do nothing
          returning id into v_notice;
          if v_notice is not null then
            insert into public.notice_reads (notice_id, member_id, workspace_id)
            select v_notice, r, p_ws from app.notice_recipients(v_new) r
            on conflict do nothing;
            get diagnostics v_count = row_count;
            v_out := v_out || jsonb_build_object(
              'action', 'notice', 'contract_id', v_new, 'project_id', c.project_id, 'notice_id', v_notice,
              'kind', 'contract_auto_renewed', 'milestone', 0, 'due_on', v_start, 'title', v_title, 'recipients', v_count
            );
          end if;
        end if;
      exception when others then
        -- This contract failed; record it, skip it for the rest of the run, and go on.
        get stacked diagnostics v_err = message_text;
        v_failed := v_failed || c.id;
        v_out := v_out || jsonb_build_object(
          'action', 'failed', 'contract_id', c.id, 'project_id', c.project_id, 'title', v_err
        );
        insert into public.audit_log (workspace_id, action, entity, entity_id, detail)
        values (p_ws, 'contract_renewal_failed', 'project_contracts', c.id, jsonb_build_object('error', v_err, 'date', v_today));
      end;
      end loop;
      exit when v_renewed = 0;
    end loop;

    -- 2. Notices due today for each project's current contract (latest starts_on).
    for c in
      select pc.* from public.project_contracts pc
      join public.projects p on p.id = pc.project_id and p.archived_at is null
      where pc.workspace_id = p_ws
        and pc.ends_on is not null
        and not exists (
          select 1 from public.project_contracts later
          where later.project_id = pc.project_id and later.starts_on > pc.starts_on
        )
    loop
      begin
      v_deadline := c.ends_on - c.notice_days;
      for v_kind in select unnest(array['contract_notice_deadline', 'contract_ending', 'contract_expired']) loop
        v_pick := null;
        if v_kind = 'contract_notice_deadline' and c.renewal in ('auto', 'manual') and v_today <= v_deadline then
          -- The most recent milestone reached: the smallest enabled offset on or before today.
          select min(d) into v_pick from unnest(w.notice_deadline_days) d where v_deadline - d <= v_today;
          v_due := v_deadline;
          v_title := format('Notice due by %s', app.long_date(v_deadline));
          v_body := case c.renewal
            when 'auto' then format(
              'The contract ends on %s and renews automatically for %s %s unless notice is given by %s.',
              app.long_date(c.ends_on), c.renewal_term_months,
              case when c.renewal_term_months = 1 then 'month' else 'months' end, app.long_date(v_deadline))
            else format(
              'The contract ends on %s. Agree on a renewal, or give notice that it ends, by %s.',
              app.long_date(c.ends_on), app.long_date(v_deadline))
          end;
        elsif v_kind = 'contract_ending' and c.renewal in ('manual', 'none') and v_today <= c.ends_on then
          select min(d) into v_pick from unnest(w.notice_end_days) d where c.ends_on - d <= v_today;
          v_due := c.ends_on;
          v_title := format('Contract ends on %s', app.long_date(c.ends_on));
          v_body := case c.renewal
            when 'none' then 'The contract does not renew.'
            else 'No renewal is recorded. Renew the contract or let it end.'
          end;
        elsif v_kind = 'contract_expired' and c.renewal in ('manual', 'none') and w.notice_on_expiry
          and v_today > c.ends_on and v_today <= c.ends_on + 7 then
          v_pick := 1;
          v_due := c.ends_on;
          v_title := format('Contract ended on %s', app.long_date(c.ends_on));
          v_body := 'No later contract is recorded. Renew it or record a new contract.';
        end if;
        continue when v_pick is null;

        if p_dry_run then
          select count(*) into v_count from app.notice_recipients(c.id);
          if exists (select 1 from public.notices n where n.contract_id = c.id and n.kind = v_kind and n.milestone = v_pick) then
            continue;
          end if;
          v_out := v_out || jsonb_build_object(
            'action', 'notice', 'contract_id', c.id, 'project_id', c.project_id,
            'kind', v_kind, 'milestone', v_pick, 'due_on', v_due, 'title', v_title, 'recipients', v_count
          );
          continue;
        end if;

        insert into public.notices (workspace_id, kind, milestone, project_id, contract_id, due_on, title, body)
        values (p_ws, v_kind, v_pick, c.project_id, c.id, v_due, v_title, v_body)
        on conflict do nothing
        returning id into v_notice;
        continue when v_notice is null;
        insert into public.notice_reads (notice_id, member_id, workspace_id)
        select v_notice, r, p_ws from app.notice_recipients(c.id) r
        on conflict do nothing;
        get diagnostics v_count = row_count;
        v_out := v_out || jsonb_build_object(
          'action', 'notice', 'contract_id', c.id, 'project_id', c.project_id, 'notice_id', v_notice,
          'kind', v_kind, 'milestone', v_pick, 'due_on', v_due, 'title', v_title, 'recipients', v_count
        );
      end loop;
      exception when others then
        get stacked diagnostics v_err = message_text;
        v_out := v_out || jsonb_build_object(
          'action', 'failed', 'contract_id', c.id, 'project_id', c.project_id, 'title', v_err
        );
        insert into public.audit_log (workspace_id, action, entity, entity_id, detail)
        values (p_ws, 'contract_notice_failed', 'project_contracts', c.id, jsonb_build_object('error', v_err, 'date', v_today));
      end;
    end loop;

    if p_dry_run then
      raise exception 'dry run' using errcode = 'TT001';
    end if;
  exception when sqlstate 'TT001' then
    -- Dry run: the renewals above are rolled back; v_out keeps what would have happened.
    null;
  end;

  return query
  select
    x ->> 'action', (x ->> 'contract_id')::uuid, (x ->> 'project_id')::uuid,
    case when p_dry_run then null else (x ->> 'notice_id')::uuid end,
    x ->> 'kind', (x ->> 'milestone')::int, (x ->> 'due_on')::date, x ->> 'title', (x ->> 'recipients')::int
  from jsonb_array_elements(v_out) x;
end
$$;

