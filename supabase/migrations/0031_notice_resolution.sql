-- Resolved notices: a notice whose contract milestone no longer applies leaves the bell.
--
-- 1. notices.resolved_at: set when the contract the notice is about is renewed, ended or
--    replaced, or its dates or renewal change so the notice's milestone no longer applies.
--    Cleared again when a change makes it apply again (for example an "End contract" that is
--    undone). The bell and the notice email leave resolved notices out.
-- 2. A notice applies while (a) no later contract of the same project exists, and (b) its due
--    date and kind still match the contract:
--      contract_notice_deadline  renewal is auto or manual, due_on = ends_on - notice_days
--      contract_ending           renewal is manual or none, due_on = ends_on
--      contract_expired          renewal is manual or none, due_on = ends_on
--      contract_auto_renewed     due_on = starts_on
-- 3. The trigger project_contracts_resolve_notices runs app.resolve_project_notices after each
--    insert, update and delete on project_contracts, so every path that changes a contract (the
--    Contract tab, Renew, End contract, the Manage agent, the daily job's roll-forward) resolves
--    in the same transaction. Computing this at read time would need the same rule in each
--    reader (bell, email, counts); the trigger keeps one rule in one place.
-- 4. The milestone key gains due_on, so a contract whose dates move gets new notices for the
--    new dates while the old ones stay resolved. run_contract_notices' dry-run check matches.

alter table public.notices add column resolved_at timestamptz;

alter table public.notices drop constraint notices_contract_id_kind_milestone_key;
alter table public.notices
  add constraint notices_contract_kind_milestone_due_key unique (contract_id, kind, milestone, due_on);

create index notices_open_idx on public.notices (project_id) where resolved_at is null;

-- Whether a notice still applies to its contract. p_later: a later contract of the project exists.
create function app.notice_applies(
  p_kind text, p_due date, p_renewal public.contract_renewal, p_starts date, p_ends date, p_notice_days int, p_later boolean
) returns boolean
  language sql immutable set search_path = ''
as $$
  select not p_later and case p_kind
    when 'contract_notice_deadline' then p_renewal in ('auto', 'manual') and p_ends is not null and p_due = p_ends - p_notice_days
    when 'contract_ending' then p_renewal in ('manual', 'none') and p_due = p_ends
    when 'contract_expired' then p_renewal in ('manual', 'none') and p_due = p_ends
    when 'contract_auto_renewed' then p_due = p_starts
    else true
  end
$$;
revoke execute on function app.notice_applies(text, date, public.contract_renewal, date, date, int, boolean) from public;

-- Sets or clears resolved_at on each notice of one project's contracts. Returns the rows changed.
create function app.resolve_project_notices(p_project uuid) returns int
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_count int;
begin
  with state as (
    select n.id,
      app.notice_applies(
        n.kind, n.due_on, c.renewal, c.starts_on, c.ends_on, c.notice_days,
        exists (
          select 1 from public.project_contracts later
          where later.project_id = c.project_id and later.starts_on > c.starts_on
        )
      ) as applies
    from public.notices n
    join public.project_contracts c on c.id = n.contract_id
    where n.project_id = p_project
  )
  update public.notices n
  set resolved_at = case when s.applies then null else now() end
  from state s
  where s.id = n.id and (n.resolved_at is null) <> s.applies;
  get diagnostics v_count = row_count;
  return v_count;
end
$$;
revoke execute on function app.resolve_project_notices(uuid) from public;
grant execute on function app.resolve_project_notices(uuid) to service_role;

create function app.resolve_notices_on_contract_change() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    perform app.resolve_project_notices(old.project_id);
  else
    perform app.resolve_project_notices(new.project_id);
    if tg_op = 'UPDATE' and old.project_id <> new.project_id then
      perform app.resolve_project_notices(old.project_id);
    end if;
  end if;
  return null;
end
$$;
revoke execute on function app.resolve_notices_on_contract_change() from public;

create trigger project_contracts_resolve_notices
  after insert or update or delete on public.project_contracts
  for each row execute function app.resolve_notices_on_contract_change();

-- Existing notices.
select app.resolve_project_notices(p.project_id) from (select distinct project_id from public.notices) p;

-- The job, unchanged from 0017 except the dry-run check, which now includes due_on.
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
          if exists (select 1 from public.notices n where n.contract_id = c.id and n.kind = v_kind and n.milestone = v_pick and n.due_on = v_due) then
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
