-- Contracts and renewal notices.
--
-- 1. project_contracts: a project's contract terms over time. The current contract is the row
--    with the latest starts_on; earlier rows are the history. ends_on is null for an open-ended
--    contract. renewal: 'auto' renews for renewal_term_months unless someone gives notice,
--    'manual' needs a new agreement, 'none' ends. notice_days: days before ends_on by which
--    notice of non-renewal or renegotiation is due. renewed_from links a row created by a
--    renewal to the row it renewed. Rows of one project may not overlap.
--    Read and write: owner, admin, and a manager on projects they manage (app.can_edit_project).
--    Members: no access. Fees stay in retainer_terms.
-- 2. Workspace settings for notices (owner and admin, through workspaces_update):
--    notice_deadline_days  days before the notice deadline that create a notice (0 is the day)
--    notice_end_days       days before ends_on that create a notice ('manual' and 'none' only)
--    notice_on_expiry      a notice the day after a contract ends without a renewal
--    notice_on_renewal     a notice the day an 'auto' contract renews
--    notice_managers       managers also receive notices for projects they manage
-- 3. notices: one row per contract, kind and milestone (unique), so a rerun adds nothing.
--    notice_reads: one row per recipient, created with the notice, holding that person's read
--    and dismissed state and whether an email was sent. A person reads their own rows and the
--    notices they received, and may change only read_at and dismissed_at on their own rows.
--    Only the daily job (service role) writes notices.
-- 4. public.run_contract_notices(ws, today, dry_run): the daily job for one workspace. It rolls
--    'auto' contracts whose end date has passed forward, then creates the notices due today.
--    Idempotent: renewals are keyed by renewed_from and (project_id, starts_on), notices by
--    (contract_id, kind, milestone). Service role only.

create type public.contract_renewal as enum ('auto', 'manual', 'none');

create table public.project_contracts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  project_id uuid not null,
  starts_on date not null,
  ends_on date,
  renewal public.contract_renewal not null default 'manual',
  renewal_term_months smallint check (renewal_term_months between 1 and 120),
  notice_days smallint not null default 30 check (notice_days between 0 and 730),
  owner_member_id uuid references public.members (id) on delete set null,
  notes text not null default '' check (length(notes) <= 4000),
  document_url text check (
    document_url is null or (length(document_url) <= 2048 and document_url ~ '^https://[^[:space:]"''<>\\]+$')
  ),
  renewed_from uuid unique references public.project_contracts (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, starts_on),
  unique (workspace_id, id),
  foreign key (workspace_id, project_id) references public.projects (workspace_id, id) on delete cascade,
  check (ends_on is null or ends_on >= starts_on),
  check (renewal <> 'auto' or (ends_on is not null and renewal_term_months is not null))
);
create index project_contracts_workspace_idx on public.project_contracts (workspace_id, project_id, starts_on);

-- before insert or update: no overlap with another row of the project, and the responsible person
-- is in the same workspace.
create function app.check_project_contract() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  new.updated_at := now();
  if new.owner_member_id is not null and not exists (
    select 1 from public.members m where m.id = new.owner_member_id and m.workspace_id = new.workspace_id
  ) then
    raise exception 'Choose a responsible person from this workspace.' using errcode = 'P0001';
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

create trigger project_contracts_check
  before insert or update on public.project_contracts
  for each row execute function app.check_project_contract();

alter table public.workspaces
  add column notice_deadline_days smallint[] not null default '{90,60,30,14,7,0}',
  add column notice_end_days smallint[] not null default '{30,7}',
  add column notice_on_expiry boolean not null default true,
  add column notice_on_renewal boolean not null default true,
  add column notice_managers boolean not null default false,
  add constraint workspaces_notice_deadline_days_check
    check (cardinality(notice_deadline_days) <= 12 and 0 <= all (notice_deadline_days) and 365 >= all (notice_deadline_days)),
  add constraint workspaces_notice_end_days_check
    check (cardinality(notice_end_days) <= 12 and 0 <= all (notice_end_days) and 365 >= all (notice_end_days));

create table public.notices (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  kind text not null check (
    kind in ('contract_notice_deadline', 'contract_ending', 'contract_expired', 'contract_auto_renewed')
  ),
  -- Days before the milestone's anchor date (the notice deadline or ends_on); 1 for an expiry,
  -- 0 for a renewal.
  milestone smallint not null default 0,
  project_id uuid not null,
  contract_id uuid not null references public.project_contracts (id) on delete cascade,
  due_on date not null,
  title text not null,
  body text not null default '',
  created_at timestamptz not null default now(),
  unique (contract_id, kind, milestone),
  foreign key (workspace_id, project_id) references public.projects (workspace_id, id) on delete cascade
);
create index notices_workspace_idx on public.notices (workspace_id, created_at);

create table public.notice_reads (
  notice_id uuid not null references public.notices (id) on delete cascade,
  member_id uuid not null references public.members (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  read_at timestamptz,
  dismissed_at timestamptz,
  -- Email delivery for this recipient: null until the job tries, then 'sent', 'no_provider',
  -- 'no_address' or 'failed'.
  email_status text check (email_status in ('sent', 'no_provider', 'no_address', 'failed')),
  email_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (notice_id, member_id)
);
create index notice_reads_member_idx on public.notice_reads (member_id, dismissed_at);

alter table public.project_contracts enable row level security;
alter table public.notices enable row level security;
alter table public.notice_reads enable row level security;

revoke all on public.project_contracts, public.notices, public.notice_reads from anon, authenticated;
grant select, insert, update, delete on public.project_contracts to authenticated;
grant select on public.notices, public.notice_reads to authenticated;
grant update (read_at, dismissed_at) on public.notice_reads to authenticated;
grant all on public.project_contracts, public.notices, public.notice_reads to service_role;

create policy project_contracts_select on public.project_contracts for select to authenticated
  using (app.can_edit_project(workspace_id, project_id));
create policy project_contracts_insert on public.project_contracts for insert to authenticated
  with check (app.can_edit_project(workspace_id, project_id));
create policy project_contracts_update on public.project_contracts for update to authenticated
  using (app.can_edit_project(workspace_id, project_id))
  with check (app.can_edit_project(workspace_id, project_id));
create policy project_contracts_delete on public.project_contracts for delete to authenticated
  using (app.can_edit_project(workspace_id, project_id));

create policy notice_reads_select on public.notice_reads for select to authenticated
  using (member_id = app.member_in(workspace_id));
create policy notice_reads_update on public.notice_reads for update to authenticated
  using (member_id = app.member_in(workspace_id))
  with check (member_id = app.member_in(workspace_id));

-- A notice is readable by the people it was sent to.
create function app.received_notice(p_notice uuid) returns boolean
  language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.notice_reads r
    join public.members m on m.id = r.member_id
    where r.notice_id = p_notice and m.user_id = auth.uid() and m.archived_at is null
  )
$$;
revoke execute on function app.received_notice(uuid) from public;
grant execute on function app.received_notice(uuid) to authenticated, service_role;

create policy notices_select on public.notices for select to authenticated
  using (app.received_notice(id));

create trigger block_workspace_move before update of workspace_id on public.project_contracts
  for each row execute function app.block_workspace_move();
create trigger block_workspace_move before update of workspace_id on public.notices
  for each row execute function app.block_workspace_move();
create trigger block_workspace_move before update of workspace_id on public.notice_reads
  for each row execute function app.block_workspace_move();

----------------------------------------------------------------------------------------------
-- The daily job
----------------------------------------------------------------------------------------------

-- "March 2, 2027"
create function app.long_date(d date) returns text
  language sql immutable set search_path = ''
as $$
  select to_char(d, 'FMMonth FMDD, YYYY')
$$;

-- The people who receive a contract's notices: the workspace's active owners and admins, the
-- contract's responsible person when active, and, when the workspace's notice_managers is on,
-- the active managers who manage the project.
create function app.notice_recipients(p_contract uuid) returns setof uuid
  language sql stable security definer set search_path = ''
as $$
  select m.id
  from public.project_contracts c
  join public.workspaces w on w.id = c.workspace_id
  join public.members m on m.workspace_id = c.workspace_id and m.archived_at is null
  where c.id = p_contract
    and (
      m.role in ('owner', 'admin')
      or m.id = c.owner_member_id
      or (
        w.notice_managers and m.role = 'manager'
        and exists (
          select 1 from public.project_members pm
          where pm.project_id = c.project_id and pm.member_id = m.id and pm.is_manager
        )
      )
    )
$$;
revoke execute on function app.notice_recipients(uuid) from public;
grant execute on function app.notice_recipients(uuid) to service_role;

-- Runs the job for one workspace on p_today (default: today in the workspace's time zone).
-- Returns one row per renewal created ('renewed') and per notice created ('notice'). With
-- p_dry_run it returns the same rows and changes nothing.
create function public.run_contract_notices(p_ws uuid, p_today date default null, p_dry_run boolean default false)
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
          and not exists (
            select 1 from public.project_contracts later
            where later.project_id = pc.project_id and later.starts_on > pc.starts_on
          )
      loop
        v_start := c.ends_on + 1;
        v_end := (v_start + make_interval(months => c.renewal_term_months))::date - 1;
        insert into public.project_contracts (
          workspace_id, project_id, starts_on, ends_on, renewal, renewal_term_months, notice_days,
          owner_member_id, notes, document_url, renewed_from
        ) values (
          c.workspace_id, c.project_id, v_start, v_end, 'auto', c.renewal_term_months, c.notice_days,
          c.owner_member_id, c.notes, c.document_url, c.id
        )
        on conflict do nothing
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

revoke execute on function public.run_contract_notices(uuid, date, boolean) from public, anon, authenticated;
grant execute on function public.run_contract_notices(uuid, date, boolean) to service_role;
revoke execute on function app.long_date(date) from public;
grant execute on function app.long_date(date) to service_role;
