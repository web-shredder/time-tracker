-- Asana and AI usage entries.
--
-- ASANA (read-only in this version: nothing is written to Asana)
-- 1. asana_connections: one per workspace, made by an owner or admin with a personal access token
--    (a person's or a service account's). The token is encrypted by the app (AES-256-GCM, the
--    helper the calendar tokens use, CALENDAR_TOKEN_KEY, with the workspace id as additional data)
--    and the role authenticated has no privilege on the table at all: the status reaches owners
--    and admins through public.asana_connection_status, and only server code with the secret key
--    reads or writes the row. estimate_field_gid names the Asana number field that holds estimates,
--    in hours, or in minutes for a duration field such as Asana's Estimated time.
-- 2. project_asana_links: a tracker project linked to one or more Asana projects (each gid once
--    per project, the primary key), created, changed and deleted by owners and admins only. Read by
--    anyone who can log to or manages the project. When the last link to an Asana project goes,
--    its cached tasks go with it.
-- 3. asana_tasks: the server's cache of the linked Asana projects' open tasks and the tasks
--    completed in the last 180 days (for the forecast's history), written with the secret key.
--    A member reads the tasks of tracker projects they can log to, a manager those of projects they
--    manage, owners and admins all. asana_project_syncs records when each Asana project was read.
-- 4. time_entries and timers gain asana_task_gid and asana_task_name. The name is a copy made when
--    the task was chosen, so it stays after a disconnect.
--
-- AI USAGE ENTRIES
-- 5. usage_entries: work done by an AI model, beside time entries: a project, a task, a date, a
--    model, token counts and requests, optionally the person who ran it, an agent name, a note and
--    an Asana task. input_tokens are the input tokens billed at the full input price,
--    cached_input_tokens the input tokens read from a prompt cache. external_id makes a sender's
--    repeated post idempotent. source: manual, api or assistant. The month lock, the archived
--    project rule (no new usage dated today or later), same-workspace references and the
--    workspace-move guard apply as for time entries.
--    Reads mirror time entries: owner and admin all, a manager the projects they manage and their
--    own, a member the rows where they are the person. Token counts are not money.
-- 6. model_prices: the workspace's price list per model with an effective date, in cents per
--    million tokens. Owner and admin read and write it.
-- 7. usage_entry_costs: the cost of each usage entry from the price effective on its date, written
--    by triggers. Owner only, like time_entry_costs. price_id is null when no price applied.
--    usage_entry_billable: whether the entry is billable (from the project's task, as for time
--    entries) and the billable amount, cost times (1 + workspaces.usage_markup_percent / 100) when
--    the workspace has a markup and the entry is billable, else null. Owner, admin, and a manager
--    for projects they manage read it; a member reads no money.
--    A price change recomputes the entries of that model from its effective date, and a markup
--    change recomputes every entry, in months that are not closed.
-- 8. workspaces.usage_markup_percent (owner and admin), and assistant_usage_project_id and
--    assistant_usage_task_id: the internal project and task where the assistant's own usage is
--    recorded, set by an owner only; null (the default) records nothing.
-- 9. api_tokens: workspace API tokens for scripts and agents. The token is shown once; only its
--    SHA-256 hash is stored, and authenticated can insert the hash but never select it. Owner and
--    admin create, list and revoke. public.api_token_authenticate (service role only) returns a
--    token's workspace and scopes when it is not revoked, and public.usage_api_insert writes a
--    batch of usage entries for the API with one result per row.

----------------------------------------------------------------------------------------------
-- Asana
----------------------------------------------------------------------------------------------

create table public.asana_connections (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  asana_workspace_gid text not null check (asana_workspace_gid ~ '^[0-9]{1,30}$'),
  asana_workspace_name text not null check (length(asana_workspace_name) <= 300),
  asana_user_name text check (asana_user_name is null or length(asana_user_name) <= 300),
  token_ciphertext text not null,
  connected_by uuid,
  connected_at timestamptz not null default now(),
  last_synced_at timestamptz,
  last_error text check (last_error is null or length(last_error) <= 500),
  estimate_field_gid text check (estimate_field_gid is null or estimate_field_gid ~ '^[0-9]{1,30}$'),
  estimate_field_name text check (estimate_field_name is null or length(estimate_field_name) <= 300),
  estimate_unit text not null default 'hours' check (estimate_unit in ('hours', 'minutes')),
  foreign key (workspace_id, connected_by) references public.members (workspace_id, id)
);

create trigger block_workspace_move before update of workspace_id on public.asana_connections
  for each row execute function app.block_workspace_move();
alter table public.asana_connections enable row level security;
revoke all on public.asana_connections from anon, authenticated;
grant all on public.asana_connections to service_role;

-- The connection's status for an owner or admin; no row for anyone else. Never the token.
create function public.asana_connection_status(p_ws uuid)
  returns table (
    asana_workspace_gid text,
    asana_workspace_name text,
    asana_user_name text,
    connected_by_name text,
    connected_at timestamptz,
    last_synced_at timestamptz,
    last_error text,
    estimate_field_gid text,
    estimate_field_name text,
    estimate_unit text
  )
  language sql stable security definer set search_path = ''
as $$
  select c.asana_workspace_gid, c.asana_workspace_name, c.asana_user_name,
         coalesce(nullif(m.name, ''), m.email::text), c.connected_at, c.last_synced_at, c.last_error,
         c.estimate_field_gid, c.estimate_field_name, c.estimate_unit
    from public.asana_connections c
    left join public.members m on m.id = c.connected_by
   where c.workspace_id = p_ws and app.role_in(p_ws) in ('owner', 'admin')
$$;
revoke execute on function public.asana_connection_status(uuid) from public, anon;
grant execute on function public.asana_connection_status(uuid) to authenticated, service_role;

create table public.project_asana_links (
  project_id uuid not null,
  asana_project_gid text not null check (asana_project_gid ~ '^[0-9]{1,30}$'),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null default '' check (length(name) <= 500),
  created_by uuid,
  created_at timestamptz not null default now(),
  primary key (project_id, asana_project_gid),
  foreign key (workspace_id, project_id) references public.projects (workspace_id, id) on delete cascade,
  foreign key (workspace_id, created_by) references public.members (workspace_id, id)
);
create index project_asana_links_gid_idx on public.project_asana_links (workspace_id, asana_project_gid);

create trigger block_workspace_move before update of workspace_id on public.project_asana_links
  for each row execute function app.block_workspace_move();
alter table public.project_asana_links enable row level security;
revoke all on public.project_asana_links from anon, authenticated;
grant select, insert, update, delete on public.project_asana_links to authenticated;
grant all on public.project_asana_links to service_role;

-- A manager or member reads the links of projects they manage or can log to. Only owners and admins
-- create, change or delete links: a link decides whose Asana tasks are cached and who reads them.
create policy project_asana_links_select on public.project_asana_links for select to authenticated
  using (
    app.role_in(workspace_id) in ('owner', 'admin')
    or app.manages_project(project_id)
    or app.can_log_to(project_id)
  );
create policy project_asana_links_insert on public.project_asana_links for insert to authenticated
  with check (app.role_in(workspace_id) in ('owner', 'admin'));
create policy project_asana_links_update on public.project_asana_links for update to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin'))
  with check (app.role_in(workspace_id) in ('owner', 'admin'));
create policy project_asana_links_delete on public.project_asana_links for delete to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin'));

-- The same rule in a trigger, so a later policy change cannot open link writes to other roles
-- (server code and the deletion functions are not checked).
create function app.project_asana_link_guard() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  v_ws uuid := case when tg_op = 'DELETE' then old.workspace_id else new.workspace_id end;
begin
  if auth.uid() is not null and coalesce(current_setting('app.deletion_op', true), '') <> 'on'
     and app.role_in(v_ws) is distinct from 'owner' and app.role_in(v_ws) is distinct from 'admin' then
    raise exception 'Only an owner or admin links Asana projects.' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end
$$;
revoke execute on function app.project_asana_link_guard() from public;
create trigger project_asana_links_guard before insert or update or delete on public.project_asana_links
  for each row execute function app.project_asana_link_guard();

-- after delete or a change of Asana project: when no link to an Asana project remains, its cached
-- tasks and read times go in the same transaction.
create function app.drop_unlinked_asana_cache() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.project_asana_links l
     where l.workspace_id = old.workspace_id and l.asana_project_gid = old.asana_project_gid
  ) then
    delete from public.asana_tasks t where t.workspace_id = old.workspace_id and t.asana_project_gid = old.asana_project_gid;
    delete from public.asana_project_syncs y where y.workspace_id = old.workspace_id and y.asana_project_gid = old.asana_project_gid;
  end if;
  return null;
end
$$;
revoke execute on function app.drop_unlinked_asana_cache() from public;

create table public.asana_tasks (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  asana_project_gid text not null check (asana_project_gid ~ '^[0-9]{1,30}$'),
  asana_task_gid text not null check (asana_task_gid ~ '^[0-9]{1,30}$'),
  name text not null default '' check (length(name) <= 1000),
  assignee_gid text,
  assignee_email text check (assignee_email is null or length(assignee_email) <= 320),
  assignee_name text check (assignee_name is null or length(assignee_name) <= 300),
  due_on date,
  start_on date,
  completed boolean not null default false,
  completed_at timestamptz,
  estimate_minutes int check (estimate_minutes is null or estimate_minutes between 0 and 1000000),
  section_gid text,
  section_name text check (section_name is null or length(section_name) <= 500),
  permalink_url text check (permalink_url is null or permalink_url ~ '^https://app\.asana\.com/'),
  modified_at timestamptz,
  fetched_at timestamptz not null default now(),
  primary key (workspace_id, asana_project_gid, asana_task_gid)
);
create index asana_tasks_task_idx on public.asana_tasks (workspace_id, asana_task_gid);

create trigger block_workspace_move before update of workspace_id on public.asana_tasks
  for each row execute function app.block_workspace_move();
alter table public.asana_tasks enable row level security;
revoke all on public.asana_tasks from anon, authenticated;
grant select on public.asana_tasks to authenticated;
grant all on public.asana_tasks to service_role;

-- True when the caller may read an Asana project's tasks: it is linked to a tracker project they
-- can log to or manage. Definer, so the policy does not depend on the links policy.
create function app.can_read_asana_project(ws uuid, gid text) returns boolean
  language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.project_asana_links l
     where l.workspace_id = ws and l.asana_project_gid = gid
       and (app.can_log_to(l.project_id) or app.manages_project(l.project_id))
  )
$$;
revoke execute on function app.can_read_asana_project(uuid, text) from public;
grant execute on function app.can_read_asana_project(uuid, text) to authenticated, service_role;

create policy asana_tasks_select on public.asana_tasks for select to authenticated
  using (
    app.role_in(workspace_id) in ('owner', 'admin')
    or app.can_read_asana_project(workspace_id, asana_project_gid)
  );

create table public.asana_project_syncs (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  asana_project_gid text not null check (asana_project_gid ~ '^[0-9]{1,30}$'),
  -- The last complete read and the last read of any kind (a complete read, or changes only).
  full_synced_at timestamptz,
  synced_at timestamptz,
  last_error text check (last_error is null or length(last_error) <= 500),
  primary key (workspace_id, asana_project_gid)
);
create trigger block_workspace_move before update of workspace_id on public.asana_project_syncs
  for each row execute function app.block_workspace_move();
alter table public.asana_project_syncs enable row level security;
revoke all on public.asana_project_syncs from anon, authenticated;
grant all on public.asana_project_syncs to service_role;

create trigger project_asana_links_drop_cache
  after delete or update of asana_project_gid on public.project_asana_links
  for each row execute function app.drop_unlinked_asana_cache();

alter table public.time_entries
  add column asana_task_gid text check (asana_task_gid is null or asana_task_gid ~ '^[0-9]{1,30}$'),
  add column asana_task_name text check (asana_task_name is null or length(asana_task_name) <= 1000),
  add constraint time_entries_asana_pair check (asana_task_name is null or asana_task_gid is not null);
create index time_entries_asana_task_idx on public.time_entries (workspace_id, asana_task_gid)
  where asana_task_gid is not null;

alter table public.timers
  add column asana_task_gid text check (asana_task_gid is null or asana_task_gid ~ '^[0-9]{1,30}$'),
  add column asana_task_name text check (asana_task_name is null or length(asana_task_name) <= 1000);

-- Logged minutes per Asana task in the workspace, over the entries the caller can read (security
-- invoker), with the tracker project of each entry. The forecast's history and the project page's
-- hours by Asana task read it.
create function public.asana_task_minutes(p_ws uuid, p_from date default null, p_to date default null)
  returns table (asana_task_gid text, project_id uuid, minutes bigint, entries bigint)
  language sql stable security invoker set search_path = ''
as $$
  select e.asana_task_gid, e.project_id, sum(e.minutes)::bigint, count(*)::bigint
    from public.time_entries e
   where e.workspace_id = p_ws and e.asana_task_gid is not null
     and (p_from is null or e.entry_date >= p_from)
     and (p_to is null or e.entry_date <= p_to)
   group by e.asana_task_gid, e.project_id
$$;
revoke execute on function public.asana_task_minutes(uuid, date, date) from public, anon;
grant execute on function public.asana_task_minutes(uuid, date, date) to authenticated, service_role;

----------------------------------------------------------------------------------------------
-- Workspace settings
----------------------------------------------------------------------------------------------

alter table public.workspaces
  add column usage_markup_percent numeric(7, 2) check (usage_markup_percent is null or usage_markup_percent between 0 and 1000),
  add column assistant_usage_project_id uuid,
  add column assistant_usage_task_id uuid,
  add constraint workspaces_assistant_usage_pair check ((assistant_usage_project_id is null) = (assistant_usage_task_id is null));

-- before insert or update on workspaces: the assistant's usage project is an internal project of
-- the same workspace with that task on its list, and only an owner sets it (with a person's
-- session; server code and migrations are not checked for the role).
create function app.check_assistant_usage_target() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if (tg_op = 'INSERT' and new.assistant_usage_project_id is null)
     or (tg_op = 'UPDATE'
         and new.assistant_usage_project_id is not distinct from old.assistant_usage_project_id
         and new.assistant_usage_task_id is not distinct from old.assistant_usage_task_id) then
    return new;
  end if;
  if auth.uid() is not null and coalesce(current_setting('app.deletion_op', true), '') <> 'on'
     and app.role_in(new.id) is distinct from 'owner' then
    raise exception 'Only an owner chooses where the assistant''s usage is recorded.' using errcode = '42501';
  end if;
  if new.assistant_usage_project_id is not null and not exists (
    select 1 from public.projects p
      join public.project_tasks pt on pt.project_id = p.id and pt.task_id = new.assistant_usage_task_id
     where p.id = new.assistant_usage_project_id and p.workspace_id = new.id and p.type = 'internal'
  ) then
    raise exception 'Choose an internal project of this workspace and one of its tasks.' using errcode = '23514';
  end if;
  return new;
end
$$;
revoke execute on function app.check_assistant_usage_target() from public;
create trigger workspaces_assistant_usage_target
  before insert or update on public.workspaces
  for each row execute function app.check_assistant_usage_target();

----------------------------------------------------------------------------------------------
-- Model prices
----------------------------------------------------------------------------------------------

create table public.model_prices (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  model text not null check (length(btrim(model)) between 1 and 200),
  provider text not null default '' check (length(provider) <= 100),
  input_per_million_cents numeric(14, 4) not null check (input_per_million_cents >= 0),
  output_per_million_cents numeric(14, 4) not null check (output_per_million_cents >= 0),
  cached_input_per_million_cents numeric(14, 4) not null default 0 check (cached_input_per_million_cents >= 0),
  effective_from date not null,
  created_at timestamptz not null default now()
);
create unique index model_prices_model_from on public.model_prices (workspace_id, lower(model), effective_from);

create trigger block_workspace_move before update of workspace_id on public.model_prices
  for each row execute function app.block_workspace_move();
alter table public.model_prices enable row level security;
revoke all on public.model_prices from anon, authenticated;
grant select, insert, update, delete on public.model_prices to authenticated;
grant all on public.model_prices to service_role;

create policy model_prices_select on public.model_prices for select to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin'));
create policy model_prices_insert on public.model_prices for insert to authenticated
  with check (app.role_in(workspace_id) in ('owner', 'admin'));
create policy model_prices_update on public.model_prices for update to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin'))
  with check (app.role_in(workspace_id) in ('owner', 'admin'));
create policy model_prices_delete on public.model_prices for delete to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin'));

----------------------------------------------------------------------------------------------
-- Usage entries
----------------------------------------------------------------------------------------------

create table public.usage_entries (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  project_id uuid not null,
  task_id uuid not null,
  entry_date date not null,
  model text not null check (length(btrim(model)) between 1 and 200),
  provider text not null default '' check (length(provider) <= 100),
  input_tokens bigint not null default 0 check (input_tokens between 0 and 100000000000),
  output_tokens bigint not null default 0 check (output_tokens between 0 and 100000000000),
  cached_input_tokens bigint not null default 0 check (cached_input_tokens between 0 and 100000000000),
  requests int not null default 1 check (requests between 1 and 10000000),
  member_id uuid,
  agent_name text check (agent_name is null or length(agent_name) <= 200),
  note text not null default '' check (length(note) <= 2000),
  asana_task_gid text check (asana_task_gid is null or asana_task_gid ~ '^[0-9]{1,30}$'),
  asana_task_name text check (asana_task_name is null or length(asana_task_name) <= 1000),
  external_id text check (external_id is null or length(external_id) between 1 and 200),
  source text not null default 'manual' check (source in ('manual', 'api', 'assistant')),
  billable boolean not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, project_id) references public.projects (workspace_id, id),
  foreign key (workspace_id, task_id) references public.tasks (workspace_id, id),
  foreign key (workspace_id, member_id) references public.members (workspace_id, id),
  foreign key (workspace_id, created_by) references public.members (workspace_id, id),
  check (input_tokens + output_tokens + cached_input_tokens > 0),
  constraint usage_entries_manual_no_external check (source <> 'manual' or external_id is null)
);
-- Idempotency keys are per source (api or assistant); a manual entry has none.
create unique index usage_entries_external_idx on public.usage_entries (workspace_id, source, external_id) where external_id is not null;
create index usage_entries_project_date_idx on public.usage_entries (project_id, entry_date);
create index usage_entries_ws_date_idx on public.usage_entries (workspace_id, entry_date);
create index usage_entries_member_idx on public.usage_entries (member_id, entry_date) where member_id is not null;

create trigger block_workspace_move before update of workspace_id on public.usage_entries
  for each row execute function app.block_workspace_move();
alter table public.usage_entries enable row level security;
revoke all on public.usage_entries from anon, authenticated;
grant select, insert, update, delete on public.usage_entries to authenticated;
grant all on public.usage_entries to service_role;

create policy usage_entries_select on public.usage_entries for select to authenticated
  using (
    app.role_in(workspace_id) in ('owner', 'admin')
    or (member_id is not null and member_id = app.member_in(workspace_id))
    or app.manages_project(project_id)
  );
-- By hand: owner and admin anywhere; a manager on projects they manage; anyone on a project they
-- can log to, as the person who ran it.
create policy usage_entries_insert on public.usage_entries for insert to authenticated
  with check (
    source = 'manual' and (
      app.role_in(workspace_id) in ('owner', 'admin')
      or app.manages_project(project_id)
      or (member_id = app.member_in(workspace_id) and app.can_log_to(project_id))
    )
  );
create policy usage_entries_update on public.usage_entries for update to authenticated
  using (
    app.role_in(workspace_id) in ('owner', 'admin')
    or app.manages_project(project_id)
    or (member_id = app.member_in(workspace_id) and source = 'manual')
  )
  with check (
    app.role_in(workspace_id) in ('owner', 'admin')
    or app.manages_project(project_id)
    or (member_id = app.member_in(workspace_id) and app.can_log_to(project_id) and source = 'manual')
  );
create policy usage_entries_delete on public.usage_entries for delete to authenticated
  using (
    app.role_in(workspace_id) in ('owner', 'admin')
    or app.manages_project(project_id)
    or (member_id = app.member_in(workspace_id) and source = 'manual')
  );

create table public.usage_entry_costs (
  entry_id uuid primary key references public.usage_entries (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  cost_cents numeric(16, 4) not null default 0,
  price_id uuid references public.model_prices (id) on delete set null
);
create trigger block_workspace_move before update of workspace_id on public.usage_entry_costs
  for each row execute function app.block_workspace_move();
alter table public.usage_entry_costs enable row level security;
revoke all on public.usage_entry_costs from anon, authenticated;
grant select on public.usage_entry_costs to authenticated;
grant all on public.usage_entry_costs to service_role;
create policy usage_entry_costs_select on public.usage_entry_costs for select to authenticated
  using (app.role_in(workspace_id) = 'owner');

create table public.usage_entry_billable (
  entry_id uuid primary key references public.usage_entries (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  project_id uuid not null,
  billable boolean not null,
  billable_cents numeric(16, 4),
  foreign key (workspace_id, project_id) references public.projects (workspace_id, id) on delete cascade
);
create trigger block_workspace_move before update of workspace_id on public.usage_entry_billable
  for each row execute function app.block_workspace_move();
alter table public.usage_entry_billable enable row level security;
revoke all on public.usage_entry_billable from anon, authenticated;
grant select on public.usage_entry_billable to authenticated;
grant all on public.usage_entry_billable to service_role;
create policy usage_entry_billable_select on public.usage_entry_billable for select to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin') or app.manages_project(project_id));

-- Recomputes the cost and billable amount of the usage entries that match every non-null filter,
-- in months that are not closed. The price is the workspace's newest price for the model (names
-- compared without case) effective on or before the entry's date.
create function app.refresh_usage_money(
  ws uuid,
  entry uuid default null,
  p_model text default null,
  from_date date default null
) returns void
  language sql volatile security definer set search_path = ''
as $$
  insert into public.usage_entry_costs (entry_id, workspace_id, cost_cents, price_id)
  select u.id, u.workspace_id,
    coalesce(round((u.input_tokens * pr.input_per_million_cents
      + u.output_tokens * pr.output_per_million_cents
      + u.cached_input_tokens * pr.cached_input_per_million_cents) / 1000000.0, 4), 0),
    pr.id
  from public.usage_entries u
  left join lateral (
    select p.* from public.model_prices p
     where p.workspace_id = u.workspace_id and lower(p.model) = lower(u.model) and p.effective_from <= u.entry_date
     order by p.effective_from desc limit 1
  ) pr on true
  where u.workspace_id = ws
    and (entry is null or u.id = entry)
    and (p_model is null or lower(u.model) = lower(p_model))
    and (from_date is null or u.entry_date >= from_date)
    and not app.month_is_locked(u.workspace_id, u.entry_date)
  on conflict (entry_id) do update set cost_cents = excluded.cost_cents, price_id = excluded.price_id;

  insert into public.usage_entry_billable (entry_id, workspace_id, project_id, billable, billable_cents)
  select u.id, u.workspace_id, u.project_id, u.billable,
    case when u.billable and w.usage_markup_percent is not null
      then round(c.cost_cents * (1 + w.usage_markup_percent / 100.0), 4) end
  from public.usage_entries u
  join public.workspaces w on w.id = u.workspace_id
  join public.usage_entry_costs c on c.entry_id = u.id
  where u.workspace_id = ws
    and (entry is null or u.id = entry)
    and (p_model is null or lower(u.model) = lower(p_model))
    and (from_date is null or u.entry_date >= from_date)
    and not app.month_is_locked(u.workspace_id, u.entry_date)
  on conflict (entry_id) do update set
    project_id = excluded.project_id, billable = excluded.billable, billable_cents = excluded.billable_cents;
$$;
revoke execute on function app.refresh_usage_money(uuid, uuid, text, date) from public;

-- before insert or update: billable from the project's task list (time entries' rule), the task
-- must be on the project, a new entry dated today or later on an archived project is refused,
-- updated_at.
-- before insert or update:
--   * the task must be on the project;
--   * billable comes from the project's task list (time entries' rule) on every insert and update,
--     unless an owner or admin (or server code) sets it explicitly; nobody else can change it;
--   * an entry dated today or later on an archived project is refused when it is added, or when
--     its date or project changes;
--   * source and external_id never change after the insert;
--   * updated_at.
create function app.usage_entry_fields() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  v_archived timestamptz;
  v_tz text;
  v_computed boolean;
  v_trusted boolean := auth.uid() is null or app.role_in(new.workspace_id) in ('owner', 'admin');
begin
  if not exists (select 1 from public.project_tasks pt where pt.project_id = new.project_id and pt.task_id = new.task_id) then
    raise exception using message = 'task_not_on_project', detail = 'Choose a task that belongs to this project.', errcode = 'P0001';
  end if;
  if tg_op = 'UPDATE' and (new.source is distinct from old.source or new.external_id is distinct from old.external_id) then
    raise exception 'The source and external_id of a usage entry cannot change.' using errcode = '23514';
  end if;

  select case when p.type in ('internal', 'time_off') then false
              else coalesce(pt.billable, t.billable_default, true) end
    into v_computed
    from public.projects p
    left join public.project_tasks pt on pt.project_id = p.id and pt.task_id = new.task_id
    left join public.tasks t on t.id = new.task_id
   where p.id = new.project_id;
  v_computed := coalesce(v_computed, true);
  if tg_op = 'INSERT' then
    if new.billable is null or not v_trusted then new.billable := v_computed; end if;
  elsif new.project_id is distinct from old.project_id or new.task_id is distinct from old.task_id then
    if not (v_trusted and new.billable is distinct from old.billable) then new.billable := v_computed; end if;
  elsif new.billable is distinct from old.billable and not v_trusted then
    new.billable := old.billable;
  end if;

  if tg_op = 'INSERT' or new.project_id is distinct from old.project_id or new.entry_date is distinct from old.entry_date then
    select p.archived_at, w.timezone into v_archived, v_tz
      from public.projects p join public.workspaces w on w.id = p.workspace_id
     where p.id = new.project_id;
    if v_archived is not null and new.entry_date >= (now() at time zone v_tz)::date then
      raise exception using message = 'project_archived', detail = 'This project is archived. Choose another project.', errcode = 'P0001';
    end if;
  end if;
  if tg_op = 'UPDATE' then
    new.updated_at := now();
  end if;
  return new;
end
$$;
revoke execute on function app.usage_entry_fields() from public;

create function app.set_usage_money() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  perform app.refresh_usage_money(new.workspace_id, new.id);
  return null;
end
$$;
revoke execute on function app.set_usage_money() from public;

-- The month lock for usage entries (time entries' app.block_locked_month reads time entry columns).
create function app.block_locked_usage_month() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and current_setting('app.deleting_workspace', true) = old.workspace_id::text then
    return old;
  end if;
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
revoke execute on function app.block_locked_usage_month() from public;

create trigger usage_entries_block_locked_month
  before insert or update or delete on public.usage_entries
  for each row execute function app.block_locked_usage_month();
create trigger usage_entries_fields
  before insert or update on public.usage_entries
  for each row execute function app.usage_entry_fields();
create trigger usage_entries_set_money
  after insert or update on public.usage_entries
  for each row execute function app.set_usage_money();

create function app.model_prices_changed() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  -- A workspace deletion removes prices and entries in one statement; nothing to recompute.
  if coalesce(current_setting('app.deletion_op', true), '') = 'on' then
    return null;
  end if;
  if tg_op in ('UPDATE', 'DELETE') then
    perform app.refresh_usage_money(old.workspace_id, null, old.model, old.effective_from);
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    perform app.refresh_usage_money(new.workspace_id, null, new.model, new.effective_from);
  end if;
  return null;
end
$$;
revoke execute on function app.model_prices_changed() from public;
-- A deleted price row is recomputed after the delete (the costs' price_id is set null first).
create trigger model_prices_recalc
  after insert or update or delete on public.model_prices
  for each row execute function app.model_prices_changed();

create function app.usage_markup_changed() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if new.usage_markup_percent is distinct from old.usage_markup_percent
     and coalesce(current_setting('app.deletion_op', true), '') <> 'on' then
    perform app.refresh_usage_money(new.id);
  end if;
  return null;
end
$$;
revoke execute on function app.usage_markup_changed() from public;
create trigger workspaces_usage_markup_recalc
  after update of usage_markup_percent on public.workspaces
  for each row execute function app.usage_markup_changed();

-- The usage entries the caller can read in a range, with names, cost for an owner only and the
-- billable amount for the roles that read it (security invoker: row-level security decides).
create function public.usage_rows(
  p_ws uuid,
  p_from date,
  p_to date,
  p_project_ids uuid[] default null,
  p_client_ids uuid[] default null
) returns table (
  id uuid,
  entry_date date,
  project_id uuid,
  project_name text,
  project_type public.project_type,
  client_id uuid,
  client_name text,
  task_id uuid,
  task_name text,
  member_id uuid,
  member_name text,
  model text,
  provider text,
  agent_name text,
  input_tokens bigint,
  output_tokens bigint,
  cached_input_tokens bigint,
  requests int,
  note text,
  asana_task_gid text,
  asana_task_name text,
  source text,
  billable boolean,
  cost_cents numeric,
  priced boolean,
  billable_cents numeric,
  created_at timestamptz
)
  language sql stable security invoker set search_path = ''
as $$
  with ctx as (select app.role_in(p_ws) as role)
  select u.id, u.entry_date, u.project_id, p.name, p.type, p.client_id, c.name, u.task_id, t.name,
         u.member_id, coalesce(nullif(m.name, ''), m.email::text),
         u.model, u.provider, u.agent_name, u.input_tokens, u.output_tokens, u.cached_input_tokens,
         u.requests, u.note, u.asana_task_gid, u.asana_task_name, u.source, u.billable,
         case when ctx.role = 'owner' then coalesce(uc.cost_cents, 0) end,
         case when ctx.role = 'owner' then uc.price_id is not null end,
         ub.billable_cents,
         u.created_at
    from ctx
    join public.usage_entries u on u.workspace_id = p_ws and u.entry_date between p_from and p_to
    join public.projects p on p.id = u.project_id
    join public.clients c on c.id = p.client_id
    join public.tasks t on t.id = u.task_id
    left join public.members m on m.id = u.member_id
    left join public.usage_entry_costs uc on uc.entry_id = u.id
    left join public.usage_entry_billable ub on ub.entry_id = u.id
   where ctx.role is not null
     and (p_project_ids is null or u.project_id = any (p_project_ids))
     and (p_client_ids is null or p.client_id = any (p_client_ids))
$$;
revoke execute on function public.usage_rows(uuid, date, date, uuid[], uuid[]) from public, anon;
grant execute on function public.usage_rows(uuid, date, date, uuid[], uuid[]) to authenticated, service_role;

----------------------------------------------------------------------------------------------
-- API tokens
----------------------------------------------------------------------------------------------

create table public.api_tokens (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 100),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  -- The last 4 characters of the token, to tell tokens apart in the list.
  token_hint text not null default '' check (length(token_hint) <= 8),
  scopes text[] not null default '{usage:write}' check (scopes <@ array['usage:write']::text[] and cardinality(scopes) >= 1),
  created_by uuid,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  foreign key (workspace_id, created_by) references public.members (workspace_id, id)
);
create index api_tokens_workspace_idx on public.api_tokens (workspace_id, created_at);

create trigger block_workspace_move before update of workspace_id on public.api_tokens
  for each row execute function app.block_workspace_move();
alter table public.api_tokens enable row level security;
revoke all on public.api_tokens from anon, authenticated;
-- Never token_hash.
grant select (id, workspace_id, name, token_hint, scopes, created_by, created_at, last_used_at, revoked_at)
  on public.api_tokens to authenticated;
grant insert (workspace_id, name, token_hash, token_hint, scopes, created_by) on public.api_tokens to authenticated;
grant update (revoked_at) on public.api_tokens to authenticated;
grant all on public.api_tokens to service_role;

create policy api_tokens_select on public.api_tokens for select to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin'));
create policy api_tokens_insert on public.api_tokens for insert to authenticated
  with check (app.role_in(workspace_id) in ('owner', 'admin') and created_by = app.member_in(workspace_id));
create policy api_tokens_update on public.api_tokens for update to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin'))
  with check (app.role_in(workspace_id) in ('owner', 'admin'));

-- A revoked token stays revoked, and the hash never changes.
create function app.api_token_guard() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at then
    raise exception 'A revoked token cannot be restored. Create a new token.' using errcode = '23514';
  end if;
  if new.token_hash is distinct from old.token_hash then
    raise exception 'A token cannot be changed. Create a new token.' using errcode = '23514';
  end if;
  return new;
end
$$;
revoke execute on function app.api_token_guard() from public;
create trigger api_tokens_guard before update on public.api_tokens
  for each row execute function app.api_token_guard();

-- after a members update: a person who is archived, removed or no longer an owner or admin loses
-- the API tokens they created (removal, archiving, a role change and account deletion all update
-- the member row).
create function app.revoke_member_api_tokens() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if new.archived_at is not null or new.removed_at is not null or new.role not in ('owner', 'admin') then
    update public.api_tokens t set revoked_at = now()
     where t.created_by = new.id and t.revoked_at is null;
  end if;
  return null;
end
$$;
revoke execute on function app.revoke_member_api_tokens() from public;
create trigger members_revoke_api_tokens
  after update of role, archived_at, removed_at on public.members
  for each row execute function app.revoke_member_api_tokens();

-- The workspace and scopes of a token that is not revoked and whose creator is still an active
-- owner or admin, and its last use (written at most once
-- a minute). read_only is true while the workspace is scheduled for deletion. Service role only.
create function public.api_token_authenticate(p_hash text)
  returns table (token_id uuid, workspace_id uuid, slug text, scopes text[], created_by uuid, read_only boolean)
  language plpgsql volatile security definer set search_path = ''
as $$
begin
  return query
    select t.id, t.workspace_id, w.slug, t.scopes, t.created_by, w.deletion_requested_at is not null
      from public.api_tokens t
      join public.workspaces w on w.id = t.workspace_id
      join public.members m on m.id = t.created_by and m.workspace_id = t.workspace_id
     where t.token_hash = p_hash and t.revoked_at is null
       and m.archived_at is null and m.removed_at is null and m.role in ('owner', 'admin');
  update public.api_tokens t set last_used_at = now()
   where t.token_hash = p_hash and t.revoked_at is null
     and (t.last_used_at is null or t.last_used_at < now() - interval '1 minute');
end
$$;
revoke execute on function public.api_token_authenticate(text) from public, anon, authenticated;
grant execute on function public.api_token_authenticate(text) to service_role;

-- Writes a batch of usage entries for the API, each in its own savepoint. Each element of p_rows
-- has project_id, task_id, entry_date, model, provider, input_tokens, output_tokens,
-- cached_input_tokens, requests, member_id, agent_name, note, asana_task_gid, asana_task_name and
-- external_id (names already resolved by the server). Returns one row per element in order:
-- created, existing (the external_id was posted before; nothing changes) or error with a sentence.
-- Service role only; the server has checked the token's workspace and scope.
create function public.usage_api_insert(p_ws uuid, p_source text, p_created_by uuid, p_rows jsonb)
  returns table (idx int, status text, id uuid, error text)
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  r jsonb;
  i int := 0;
  v_id uuid;
  v_msg text;
  v_detail text;
begin
  if p_source not in ('api', 'assistant') then
    raise exception 'Unknown source.';
  end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 500 then
    raise exception 'Send an array of at most 500 entries.';
  end if;
  if exists (select 1 from public.workspaces w where w.id = p_ws and w.deletion_requested_at is not null) then
    raise exception 'This workspace is scheduled for deletion and is read-only.' using hint = 'workspace_pending_deletion';
  end if;
  for r in select value from jsonb_array_elements(p_rows) loop
    idx := i;
    i := i + 1;
    v_id := null;
    if nullif(r ->> 'external_id', '') is not null then
      select u.id into v_id from public.usage_entries u
       where u.workspace_id = p_ws and u.source = p_source and u.external_id = r ->> 'external_id';
      if v_id is not null then
        status := 'existing'; id := v_id; error := null;
        return next;
        continue;
      end if;
    end if;
    begin
      insert into public.usage_entries (
        workspace_id, project_id, task_id, entry_date, model, provider, input_tokens, output_tokens,
        cached_input_tokens, requests, member_id, agent_name, note, asana_task_gid, asana_task_name,
        external_id, source, created_by)
      values (
        p_ws, (r ->> 'project_id')::uuid, (r ->> 'task_id')::uuid, (r ->> 'entry_date')::date,
        r ->> 'model', coalesce(r ->> 'provider', ''),
        coalesce((r ->> 'input_tokens')::bigint, 0), coalesce((r ->> 'output_tokens')::bigint, 0),
        coalesce((r ->> 'cached_input_tokens')::bigint, 0), coalesce((r ->> 'requests')::int, 1),
        nullif(r ->> 'member_id', '')::uuid, nullif(r ->> 'agent_name', ''), coalesce(r ->> 'note', ''),
        nullif(r ->> 'asana_task_gid', ''), nullif(r ->> 'asana_task_name', ''),
        nullif(r ->> 'external_id', ''), p_source, p_created_by)
      returning usage_entries.id into v_id;
      status := 'created'; id := v_id; error := null;
    exception
      when unique_violation then
        select u.id into v_id from public.usage_entries u
         where u.workspace_id = p_ws and u.source = p_source and u.external_id = r ->> 'external_id';
        status := 'existing'; id := v_id; error := null;
      when others then
        get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
        status := 'error'; id := null;
        error := case
          when v_msg = 'month_locked' then 'The month of entry_date is closed.'
          when v_msg = 'project_archived' then 'The project is archived. Usage dated today or later is refused.'
          when v_msg = 'task_not_on_project' then 'The task is not on the project''s task list.'
          when v_msg like '%input_tokens + output_tokens%' or v_msg like '%usage_entries_check%' then 'Send at least one token.'
          else 'The entry could not be saved.' end;
    end;
    return next;
  end loop;
end
$$;
revoke execute on function public.usage_api_insert(uuid, text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.usage_api_insert(uuid, text, uuid, jsonb) to service_role;

----------------------------------------------------------------------------------------------
-- Read-only while a workspace deletion is scheduled (0040), on every new workspace table
----------------------------------------------------------------------------------------------

do $$
declare
  t text;
begin
  foreach t in array array['asana_connections', 'project_asana_links', 'asana_tasks', 'asana_project_syncs',
    'model_prices', 'usage_entries', 'usage_entry_costs', 'usage_entry_billable', 'api_tokens']
  loop
    execute format('drop trigger if exists block_pending_deletion on public.%I', t);
    execute format(
      'create trigger block_pending_deletion before insert or update or delete on public.%I
         for each row execute function app.block_pending_deletion()', t);
  end loop;
end;
$$;
