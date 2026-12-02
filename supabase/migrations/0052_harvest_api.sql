-- Harvest-compatible API at /api/v2 (docs/api/README.md, src/server/harvest-api).
--
-- 1. workspaces.account_id: a stable integer per workspace, the value a Harvest client sends in
--    Harvest-Account-Id. Allocated from a sequence, shown in Settings, API tokens, and never
--    changed.
--
-- 2. api_ids: the integer id of each record the API returns. Harvest ids are integers and Harvest
--    clients parse them as integers; this schema uses UUIDs. One row per record and kind:
--      user (members), client, project, task, time_entry (time_entries and running timers),
--      task_assignment (project_tasks), user_assignment (project_members), role (teams),
--      billable_rate (member_rates of kind billable; cost rates get none).
--    A record imported from Harvest keeps its Harvest id (members, clients, projects, tasks and
--    time_entries store it in harvest_id) when that integer is free in the workspace; every other
--    record gets the next integer above the highest one the workspace has for that kind
--    (api_id_counters). Triggers write the row when the record is inserted and remove it when the
--    record is deleted, so every record has one; the rows of existing records are written below.
--    The row also holds the record's created_at and updated_at for the API's updated_since filter,
--    since most of these tables have no updated_at of their own.
--    A running timer is a time entry in the API: timers.api_ref names it, and when the timer
--    stops, the entry it writes takes over the timer's integer, so a client sees one id.
--    Read: a person reads a row only while they can read the record it names (each policy asks
--    the record's own table, under that table's row-level security). Nobody writes it directly.
--
-- 3. API tokens for every role. A token acts as the person who created it: the API signs in as
--    that person (src/server/harvest-api/session.ts) and every read and write goes through
--    row-level security and the app's own server functions, so a token never reaches more than
--    its creator can in the app. New scopes: time:write, projects:write, clients:write and
--    people:write. Owners and admins list and revoke every token of the workspace; everyone else
--    lists their own and revokes it through public.revoke_api_token. A token's scopes are limited
--    to what its creator's role may use (app.api_scopes_allowed), and nothing of a token but
--    revoked_at ever changes. A token is revoked when
--    its creator is archived, removed or given a lower role. public.api_token_authenticate (the
--    /api/w/<slug> endpoints) still accepts only tokens of active owners and admins.
--    public.api_token_identity (service role only) returns the creator and role of any active
--    person's token, for /api/v2.
--
-- 4. api_token_sessions: the encrypted session the API keeps for a token (service role only),
--    deleted when the token is revoked or deleted.

----------------------------------------------------------------------------------------------
-- 1. Account id
----------------------------------------------------------------------------------------------

create sequence public.workspace_account_id_seq start with 100001;
alter table public.workspaces add column account_id bigint;
-- The deletion guard (0040) refuses writes to a workspace scheduled for deletion; this is not one.
select set_config('app.deletion_op', 'on', true);
update public.workspaces w
   set account_id = s.n
  from (select id, nextval('public.workspace_account_id_seq') as n from public.workspaces order by created_at, id) s
 where s.id = w.id;
select set_config('app.deletion_op', '', true);
alter table public.workspaces
  alter column account_id set default nextval('public.workspace_account_id_seq'),
  alter column account_id set not null,
  add constraint workspaces_account_id_key unique (account_id);
alter sequence public.workspace_account_id_seq owned by public.workspaces.account_id;

create function app.block_account_id_change() returns trigger
  language plpgsql set search_path = ''
as $$
begin
  if new.account_id is distinct from old.account_id then
    raise exception 'The account id of a workspace cannot change.' using errcode = '23514';
  end if;
  return new;
end
$$;
revoke execute on function app.block_account_id_change() from public;
create trigger workspaces_account_id_fixed before update of account_id on public.workspaces
  for each row execute function app.block_account_id_change();

-- workspaces.api_query_tokens: "Accept API tokens in the URL (for older Harvest integrations)".
-- Off by default. When on, /api/v2 accepts a token in the access_token query parameter for GET
-- requests only; a token in a URL ends up in server logs, browser history and proxies. Owners and
-- admins change it (the workspaces update policy of 0002).
alter table public.workspaces add column api_query_tokens boolean not null default false;

----------------------------------------------------------------------------------------------
-- 2. Integer ids
----------------------------------------------------------------------------------------------

alter table public.timers add column api_ref uuid not null default gen_random_uuid();

create table public.api_ids (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  kind text not null check (kind in ('user', 'client', 'project', 'task', 'time_entry', 'task_assignment', 'user_assignment', 'role', 'billable_rate')),
  ref uuid not null,
  -- The second key of an assignment (the task or the person); the zero uuid otherwise.
  ref2 uuid not null default '00000000-0000-0000-0000-000000000000',
  int_id bigint not null check (int_id > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, kind, ref, ref2),
  unique (workspace_id, kind, int_id)
);
create index api_ids_updated_idx on public.api_ids (workspace_id, kind, updated_at);

create table public.api_id_counters (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  kind text not null,
  last_id bigint not null default 0,
  primary key (workspace_id, kind)
);

alter table public.api_ids enable row level security;
alter table public.api_id_counters enable row level security;
revoke all on public.api_ids, public.api_id_counters from anon, authenticated;
grant select on public.api_ids to authenticated;
grant all on public.api_ids, public.api_id_counters to service_role;
create trigger block_workspace_move before update of workspace_id on public.api_ids
  for each row execute function app.block_workspace_move();
create trigger block_workspace_move before update of workspace_id on public.api_id_counters
  for each row execute function app.block_workspace_move();

-- A row is readable while the record it names is readable by the same person.
create policy api_ids_select on public.api_ids for select to authenticated
  using (
    app.member_in(workspace_id) is not null
    and case kind
      when 'user' then exists (select 1 from public.members x where x.id = ref)
      when 'client' then exists (select 1 from public.clients x where x.id = ref)
      when 'project' then exists (select 1 from public.projects x where x.id = ref)
      when 'task' then exists (select 1 from public.tasks x where x.id = ref)
      when 'time_entry' then exists (select 1 from public.time_entries x where x.id = ref)
        or exists (select 1 from public.timers x where x.api_ref = ref)
      when 'task_assignment' then exists (select 1 from public.project_tasks x where x.project_id = ref and x.task_id = ref2)
      when 'user_assignment' then exists (select 1 from public.project_members x where x.project_id = ref and x.member_id = ref2)
      when 'role' then exists (select 1 from public.teams x where x.id = ref)
      when 'billable_rate' then exists (select 1 from public.member_rates x where x.id = ref)
      else false
    end
  );

-- The integer of a record, written when it is missing: its Harvest id when that is free in the
-- workspace, else the next integer above the highest one of its kind.
create function app.api_id_assign(p_ws uuid, p_kind text, p_ref uuid, p_ref2 uuid, p_harvest bigint, p_created timestamptz)
  returns bigint
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_ref2 uuid := coalesce(p_ref2, '00000000-0000-0000-0000-000000000000'::uuid);
  v_id bigint;
begin
  select i.int_id into v_id from public.api_ids i
   where i.workspace_id = p_ws and i.kind = p_kind and i.ref = p_ref and i.ref2 = v_ref2;
  if found then
    return v_id;
  end if;
  -- One counter row per workspace and kind; locking it orders concurrent inserts.
  insert into public.api_id_counters as c (workspace_id, kind, last_id) values (p_ws, p_kind, 0)
  on conflict (workspace_id, kind) do update set last_id = c.last_id;
  perform 1 from public.api_id_counters c where c.workspace_id = p_ws and c.kind = p_kind for update;
  if p_harvest is not null and p_harvest > 0
     and not exists (select 1 from public.api_ids i where i.workspace_id = p_ws and i.kind = p_kind and i.int_id = p_harvest) then
    v_id := p_harvest;
    update public.api_id_counters c set last_id = greatest(c.last_id, p_harvest)
     where c.workspace_id = p_ws and c.kind = p_kind;
  else
    update public.api_id_counters c set last_id = c.last_id + 1
     where c.workspace_id = p_ws and c.kind = p_kind
    returning c.last_id into v_id;
    -- An imported Harvest id above the counter could hold this integer; skip past it.
    while exists (select 1 from public.api_ids i where i.workspace_id = p_ws and i.kind = p_kind and i.int_id = v_id) loop
      update public.api_id_counters c set last_id = c.last_id + 1
       where c.workspace_id = p_ws and c.kind = p_kind
      returning c.last_id into v_id;
    end loop;
  end if;
  insert into public.api_ids (workspace_id, kind, ref, ref2, int_id, created_at, updated_at)
  values (p_ws, p_kind, p_ref, v_ref2, v_id, coalesce(p_created, now()), coalesce(p_created, now()));
  return v_id;
end
$$;
revoke execute on function app.api_id_assign(uuid, text, uuid, uuid, bigint, timestamptz) from public;

create function app.api_id_touch(p_ws uuid, p_kind text, p_ref uuid, p_ref2 uuid) returns void
  language sql volatile security definer set search_path = ''
as $$
  update public.api_ids i set updated_at = now()
   where i.workspace_id = p_ws and i.kind = p_kind and i.ref = p_ref
     and i.ref2 = coalesce(p_ref2, '00000000-0000-0000-0000-000000000000'::uuid)
     and i.updated_at < now();
$$;
revoke execute on function app.api_id_touch(uuid, text, uuid, uuid) from public;

-- after insert, update or delete on a record table: its api_ids row. TG_ARGV[0] is the kind.
create function app.api_ids_sync() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  v_kind text := tg_argv[0];
  v_row jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end);
  v_ws uuid := (v_row ->> 'workspace_id')::uuid;
  v_ref uuid;
  v_ref2 uuid;
  v_harvest bigint;
  v_timer_ref uuid;
begin
  if v_kind = 'task_assignment' then
    v_ref := (v_row ->> 'project_id')::uuid; v_ref2 := (v_row ->> 'task_id')::uuid;
  elsif v_kind = 'user_assignment' then
    v_ref := (v_row ->> 'project_id')::uuid; v_ref2 := (v_row ->> 'member_id')::uuid;
  elsif v_kind = 'timer' then
    v_ref := (v_row ->> 'api_ref')::uuid;
  else
    v_ref := (v_row ->> 'id')::uuid;
  end if;
  if v_kind = 'timer' then
    v_kind := 'time_entry';
  end if;

  if tg_op = 'DELETE' then
    delete from public.api_ids i
     where i.workspace_id = v_ws and i.kind = v_kind and i.ref = v_ref
       and i.ref2 = coalesce(v_ref2, '00000000-0000-0000-0000-000000000000'::uuid);
    return null;
  end if;

  if tg_op = 'UPDATE' then
    perform app.api_id_touch(v_ws, v_kind, v_ref, v_ref2);
    return null;
  end if;

  -- An entry written by a timer's stop takes over the integer of that person's running timer.
  if tg_table_name = 'time_entries' and v_row ->> 'source' = 'timer' then
    select t.api_ref into v_timer_ref from public.timers t
     where t.workspace_id = v_ws and t.member_id = (v_row ->> 'member_id')::uuid;
    if found then
      update public.api_ids i set ref = v_ref, updated_at = now()
       where i.workspace_id = v_ws and i.kind = 'time_entry' and i.ref = v_timer_ref;
      if found then
        return null;
      end if;
    end if;
  end if;

  v_harvest := nullif(v_row ->> 'harvest_id', '')::bigint;
  perform app.api_id_assign(v_ws, v_kind, v_ref, v_ref2, v_harvest, coalesce((v_row ->> 'created_at')::timestamptz, now()));
  return null;
end
$$;
revoke execute on function app.api_ids_sync() from public;

create trigger api_ids_sync after insert or update or delete on public.members
  for each row execute function app.api_ids_sync('user');
create trigger api_ids_sync after insert or update or delete on public.clients
  for each row execute function app.api_ids_sync('client');
create trigger api_ids_sync after insert or update or delete on public.projects
  for each row execute function app.api_ids_sync('project');
create trigger api_ids_sync after insert or update or delete on public.tasks
  for each row execute function app.api_ids_sync('task');
-- time_entries keep their own updated_at, so only inserts and deletes.
create trigger api_ids_sync after insert or delete on public.time_entries
  for each row execute function app.api_ids_sync('time_entry');
create trigger api_ids_sync after insert or update or delete on public.timers
  for each row execute function app.api_ids_sync('timer');
create trigger api_ids_sync after insert or update or delete on public.project_tasks
  for each row execute function app.api_ids_sync('task_assignment');
create trigger api_ids_sync after insert or update or delete on public.project_members
  for each row execute function app.api_ids_sync('user_assignment');
create trigger api_ids_sync after insert or update or delete on public.teams
  for each row execute function app.api_ids_sync('role');
-- Billable rates only; cost rates have no integer, since the API never returns them.
create trigger api_ids_sync after insert or update on public.member_rates
  for each row when (new.kind = 'billable') execute function app.api_ids_sync('billable_rate');
create trigger api_ids_sync_delete after delete on public.member_rates
  for each row when (old.kind = 'billable') execute function app.api_ids_sync('billable_rate');

-- after a change of a record's rates or terms: the record's updated_at.
create function app.api_ids_touch_related() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  v_row jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end);
  v_ws uuid := (v_row ->> 'workspace_id')::uuid;
begin
  if tg_table_name in ('project_rates', 'retainer_terms') then
    perform app.api_id_touch(v_ws, 'project', (v_row ->> 'project_id')::uuid, null);
  elsif tg_table_name = 'project_member_rates' then
    perform app.api_id_touch(v_ws, 'user_assignment', (v_row ->> 'project_id')::uuid, (v_row ->> 'member_id')::uuid);
  elsif tg_table_name = 'member_rates' then
    perform app.api_id_touch(v_ws, 'user', (v_row ->> 'member_id')::uuid, null);
  elsif tg_table_name = 'team_members' then
    perform app.api_id_touch(v_ws, 'role', (v_row ->> 'team_id')::uuid, null);
  end if;
  return null;
end
$$;
revoke execute on function app.api_ids_touch_related() from public;
create trigger api_ids_touch after insert or update or delete on public.project_rates
  for each row execute function app.api_ids_touch_related();
create trigger api_ids_touch after insert or update or delete on public.retainer_terms
  for each row execute function app.api_ids_touch_related();
create trigger api_ids_touch after insert or update or delete on public.project_member_rates
  for each row execute function app.api_ids_touch_related();
create trigger api_ids_touch after insert or update or delete on public.member_rates
  for each row execute function app.api_ids_touch_related();
create trigger api_ids_touch after insert or update or delete on public.team_members
  for each row execute function app.api_ids_touch_related();

-- Integers for the records that exist now, set-based (a workspace can hold tens of thousands of
-- imported entries): imported records keep their Harvest ids, then the rest get the integers above
-- the highest one of their kind, in creation order; the counters start at the highest integer.
create temporary table api_ids_backfill on commit drop as
  select workspace_id, 'user' as kind, id as ref, null::uuid as ref2, harvest_id, created_at from public.members
  union all select workspace_id, 'client', id, null, harvest_id, created_at from public.clients
  union all select workspace_id, 'project', id, null, harvest_id, created_at from public.projects
  union all select workspace_id, 'task', id, null, harvest_id, created_at from public.tasks
  union all select workspace_id, 'time_entry', id, null, harvest_id, created_at from public.time_entries
  union all select workspace_id, 'time_entry', api_ref, null, null, created_at from public.timers
  union all select workspace_id, 'task_assignment', project_id, task_id, null, created_at from public.project_tasks
  union all select workspace_id, 'user_assignment', project_id, member_id, null, created_at from public.project_members
  union all select workspace_id, 'role', id, null, null, created_at from public.teams
  union all select workspace_id, 'billable_rate', id, null, null, created_at from public.member_rates where kind = 'billable';

-- harvest_id is unique per workspace in each of its tables (0001), so these do not collide.
insert into public.api_ids (workspace_id, kind, ref, ref2, int_id, created_at, updated_at)
select workspace_id, kind, ref, coalesce(ref2, '00000000-0000-0000-0000-000000000000'::uuid), harvest_id, created_at, created_at
  from api_ids_backfill where harvest_id is not null and harvest_id > 0;

insert into public.api_ids (workspace_id, kind, ref, ref2, int_id, created_at, updated_at)
select b.workspace_id, b.kind, b.ref, coalesce(b.ref2, '00000000-0000-0000-0000-000000000000'::uuid),
       coalesce(m.top, 0) + row_number() over (partition by b.workspace_id, b.kind order by b.created_at, b.ref),
       b.created_at, b.created_at
  from api_ids_backfill b
  left join (select workspace_id, kind, max(int_id) as top from public.api_ids group by 1, 2) m
    on m.workspace_id = b.workspace_id and m.kind = b.kind
 where b.harvest_id is null or b.harvest_id <= 0;

insert into public.api_id_counters (workspace_id, kind, last_id)
select workspace_id, kind, max(int_id) from public.api_ids group by 1, 2;

-- The read-only guard of a workspace scheduled for deletion (0040), as on every workspace table.
create trigger block_pending_deletion before insert or update or delete on public.api_ids
  for each row execute function app.block_pending_deletion();
create trigger block_pending_deletion before insert or update or delete on public.api_id_counters
  for each row execute function app.block_pending_deletion();

----------------------------------------------------------------------------------------------
-- 3. Tokens for every role
----------------------------------------------------------------------------------------------

alter table public.api_tokens drop constraint api_tokens_scopes_check;
alter table public.api_tokens add constraint api_tokens_scopes_check check (
  scopes <@ array['usage:write', 'reports:read', 'rates:read', 'people:read', 'time:write', 'projects:write', 'clients:write', 'people:write']::text[]
  and cardinality(scopes) >= 1
  -- rates:read and people:read only add fields to reads.
  and (not (scopes && array['rates:read', 'people:read']::text[]) or 'reports:read' = any (scopes))
);

drop policy api_tokens_select on public.api_tokens;
drop policy api_tokens_insert on public.api_tokens;
drop policy api_tokens_update on public.api_tokens;
create policy api_tokens_select on public.api_tokens for select to authenticated
  using (
    app.role_in(workspace_id) in ('owner', 'admin')
    or (created_by = app.member_in(workspace_id) and created_by is not null)
  );
-- The scopes a role may hold. A token never holds a scope its creator's role could not use:
-- usage:write and people:write for owners and admins; projects:write and clients:write also for
-- managers; reports:read, rates:read, people:read and time:write for everyone (the reads and the
-- time writes still return and change only what row-level security allows that person).
create function app.api_scopes_allowed(p_role public.member_role, p_scopes text[]) returns boolean
  language sql immutable set search_path = ''
as $$
  select p_role is not null and p_scopes <@ case
    when p_role in ('owner', 'admin') then array['usage:write', 'reports:read', 'rates:read', 'people:read', 'time:write', 'projects:write', 'clients:write', 'people:write']
    when p_role = 'manager' then array['reports:read', 'rates:read', 'people:read', 'time:write', 'projects:write', 'clients:write']
    else array['reports:read', 'rates:read', 'people:read', 'time:write']
  end::text[]
$$;
revoke execute on function app.api_scopes_allowed(public.member_role, text[]) from public;
grant execute on function app.api_scopes_allowed(public.member_role, text[]) to authenticated, service_role;

create policy api_tokens_insert on public.api_tokens for insert to authenticated
  with check (
    created_by = app.member_in(workspace_id)
    and app.api_scopes_allowed(app.role_in(workspace_id), scopes)
  );
-- Direct updates: owners and admins only, and only revoked_at (the column grant of 0042). Anyone
-- else revokes their own token through public.revoke_api_token.
create policy api_tokens_update on public.api_tokens for update to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin'))
  with check (app.role_in(workspace_id) in ('owner', 'admin'));

-- before update: a token's scopes, hash, creator and workspace never change, and a revoked token
-- stays revoked, whoever writes (the column grants already stop the API role; this also covers
-- security definer code).
create or replace function app.api_token_guard() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at then
    raise exception 'A revoked token cannot be restored. Create a new token.' using errcode = '23514';
  end if;
  if new.token_hash is distinct from old.token_hash or new.scopes is distinct from old.scopes
     or new.created_by is distinct from old.created_by or new.workspace_id is distinct from old.workspace_id then
    raise exception 'A token cannot be changed. Create a new token.' using errcode = '23514';
  end if;
  return new;
end
$$;

-- Revokes a token: the caller's own, or any token of the workspace for an owner or admin.
-- Returns false when there is no such token that is still active.
create function public.revoke_api_token(p_token uuid) returns boolean
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_ws uuid;
  v_by uuid;
  v_allowed boolean;
begin
  if auth.uid() is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  select t.workspace_id, t.created_by into v_ws, v_by from public.api_tokens t where t.id = p_token and t.revoked_at is null;
  if not found or v_ws is null then
    return false;
  end if;
  -- Fails closed: a caller with no role in the workspace gets nulls here, which count as false.
  v_allowed := coalesce(app.role_in(v_ws) in ('owner', 'admin'), false)
            or coalesce(v_by = app.member_in(v_ws), false);
  if not v_allowed then
    return false;
  end if;
  update public.api_tokens t set revoked_at = now() where t.id = p_token and t.revoked_at is null;
  return true;
end
$$;
revoke execute on function public.revoke_api_token(uuid) from public, anon;
grant execute on function public.revoke_api_token(uuid) to authenticated;

-- after a members update: the person's tokens are revoked when they are archived or removed, and
-- when their role is lowered. A token of an owner or admin who becomes a manager or member would
-- otherwise keep reading the whole workspace through /api/w/<slug>/v1.
create or replace function app.revoke_member_api_tokens() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  v_rank_old int := case old.role when 'owner' then 3 when 'admin' then 2 when 'manager' then 1 else 0 end;
  v_rank_new int := case new.role when 'owner' then 3 when 'admin' then 2 when 'manager' then 1 else 0 end;
begin
  if new.archived_at is not null or new.removed_at is not null or v_rank_new < v_rank_old then
    update public.api_tokens t set revoked_at = now()
     where t.created_by = new.id and t.revoked_at is null;
  end if;
  return null;
end
$$;

-- The token, its workspace and the person it acts as, for a token that is not revoked and whose
-- creator is an active person with a sign-in. read_only is true while the workspace is scheduled
-- for deletion. Writes last_used_at at most once a minute. Service role only.
create function public.api_token_identity(p_hash text)
  returns table (
    token_id uuid, workspace_id uuid, slug text, account_id bigint, scopes text[],
    member_id uuid, user_id uuid, role public.member_role, read_only boolean, query_tokens boolean
  )
  language plpgsql volatile security definer set search_path = ''
as $$
begin
  return query
    select t.id, t.workspace_id, w.slug, w.account_id, t.scopes, m.id, m.user_id, m.role, w.deletion_requested_at is not null,
           w.api_query_tokens
      from public.api_tokens t
      join public.workspaces w on w.id = t.workspace_id
      join public.members m on m.id = t.created_by and m.workspace_id = t.workspace_id
     where t.token_hash = p_hash and t.revoked_at is null
       and m.archived_at is null and m.removed_at is null and m.user_id is not null;
  update public.api_tokens t set last_used_at = now()
   where t.token_hash = p_hash and t.revoked_at is null
     and (t.last_used_at is null or t.last_used_at < now() - interval '1 minute');
end
$$;
revoke execute on function public.api_token_identity(text) from public, anon, authenticated;
grant execute on function public.api_token_identity(text) to service_role;

----------------------------------------------------------------------------------------------
-- 4. Token sessions
----------------------------------------------------------------------------------------------

create table public.api_token_sessions (
  token_id uuid primary key references public.api_tokens (id) on delete cascade,
  -- AES-256-GCM, with the token id as additional data (src/server/calendar/crypto.ts).
  ciphertext text not null,
  expires_at timestamptz not null,
  updated_at timestamptz not null default now()
);
alter table public.api_token_sessions enable row level security;
revoke all on public.api_token_sessions from anon, authenticated;
grant all on public.api_token_sessions to service_role;

create function app.drop_revoked_token_session() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if new.revoked_at is not null then
    delete from public.api_token_sessions s where s.token_id = new.id;
  end if;
  return null;
end
$$;
revoke execute on function app.drop_revoked_token_session() from public;
create trigger api_tokens_drop_session after update of revoked_at on public.api_tokens
  for each row execute function app.drop_revoked_token_session();

----------------------------------------------------------------------------------------------
-- 5. Reads for /api/v2
----------------------------------------------------------------------------------------------
-- Each public.hv_* function is security invoker: it runs with the session of the token's creator,
-- so row-level security decides what it returns, exactly as for that person in the app. Money
-- goes through the app.hv_* helpers, which return a fee or billable rate only under the app's
-- rule (an owner or admin, or a manager-role person who manages the project:
-- app.can_edit_project) and null otherwise. No function returns a cost rate, a cost or a margin.

-- The integer of a record for the caller, or null when they cannot read it.
create function public.hv_int(p_ws uuid, p_kind text, p_ref uuid, p_ref2 uuid default null) returns bigint
  language sql stable security invoker set search_path = ''
as $$
  select i.int_id from public.api_ids i
   where i.workspace_id = p_ws and i.kind = p_kind and i.ref = p_ref
     and i.ref2 = coalesce(p_ref2, '00000000-0000-0000-0000-000000000000'::uuid)
$$;

-- A project's fee, cap, project rate and current retainer terms, under the fee rule.
create function app.hv_project_money(p_project uuid)
  returns table (fee_cents bigint, rate_cents int, monthly_fee_cents bigint)
  language sql stable security definer set search_path = ''
as $$
  select p.budget_cents,
         (select r.rate_cents from public.project_rates r where r.project_id = p.id),
         (select t.monthly_fee_cents from public.retainer_terms t
           where t.project_id = p.id and t.effective_from <= current_date
           order by t.effective_from desc limit 1)
    from public.projects p
   where p.id = p_project and app.can_edit_project(p.workspace_id, p.id)
$$;

-- A project's budget in hours: the hours budget, or a retainer's monthly hours in effect today.
-- Hours are not money; every person who can read the project reads them.
create function app.hv_project_budget(p_project uuid)
  returns table (budget_minutes int, monthly boolean, rollover_months smallint)
  language sql stable security definer set search_path = ''
as $$
  select case when p.type = 'retainer' then t.monthly_minutes else p.budget_minutes end,
         p.type = 'retainer',
         t.rollover_months
    from public.projects p
    left join lateral (
      select x.monthly_minutes, x.rollover_months from public.retainer_terms x
       where x.project_id = p.id and x.effective_from <= current_date
       order by x.effective_from desc limit 1
    ) t on true
   where p.id = p_project and app.role_in(p.workspace_id) is not null
$$;

-- The billable rate of an entry, under the fee rule.
create function app.hv_entry_rate(p_entry uuid) returns int
  language sql stable security definer set search_path = ''
as $$
  select m.billable_rate_cents from public.time_entry_money m
    join public.time_entries e on e.id = m.entry_id
   where m.entry_id = p_entry and app.can_edit_project(e.workspace_id, e.project_id)
$$;

-- A person's billable rate on a project (their rate on the project, else the project rate), under
-- the fee rule.
create function app.hv_assignment_rate(p_project uuid, p_member uuid) returns int
  language sql stable security definer set search_path = ''
as $$
  select coalesce(
           (select r.rate_cents from public.project_member_rates r where r.project_id = p.id and r.member_id = p_member),
           (select r.rate_cents from public.project_rates r where r.project_id = p.id))
    from public.projects p
   where p.id = p_project and app.can_edit_project(p.workspace_id, p.id)
$$;

-- True when the month of the date is closed.
create function app.hv_month_locked(p_ws uuid, p_date date) returns boolean
  language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.month_locks l where l.workspace_id = p_ws and l.month = date_trunc('month', p_date)::date)
     and app.role_in(p_ws) is not null
$$;

revoke execute on function
  app.hv_project_money(uuid), app.hv_project_budget(uuid), app.hv_entry_rate(uuid),
  app.hv_assignment_rate(uuid, uuid), app.hv_month_locked(uuid, date)
from public;
grant execute on function
  app.hv_project_money(uuid), app.hv_project_budget(uuid), app.hv_entry_rate(uuid),
  app.hv_assignment_rate(uuid, uuid), app.hv_month_locked(uuid, date)
to authenticated;

-- The workspace's settings the company object needs.
create function public.hv_company(p_ws uuid)
  returns table (name text, slug text, account_id bigint, timezone text, week_starts_on smallint, notes_required boolean, read_only boolean)
  language sql stable security invoker set search_path = ''
as $$
  select w.name, w.slug, w.account_id, w.timezone, w.week_starts_on, w.notes_required, w.deletion_requested_at is not null
    from public.workspaces w where w.id = p_ws
$$;

-- People. The default billable rate comes from member_rates under its own policy (owner, admin
-- and manager read billable rows; members read none). Cost rates are never read.
create function public.hv_users(p_ws uuid)
  returns table (
    id uuid, int_id bigint, name text, email text, role public.member_role, weekly_capacity_minutes int,
    is_active boolean, avatar_url text, default_rate_cents int, team_names text[], created_at timestamptz, updated_at timestamptz
  )
  language sql stable security invoker set search_path = ''
as $$
  select m.id, i.int_id, m.name, m.email::text, m.role, m.weekly_capacity_minutes, m.archived_at is null, m.avatar_url,
         (select r.cents from public.member_rates r
           where r.member_id = m.id and r.kind = 'billable' and r.effective_from <= current_date
           order by r.effective_from desc limit 1),
         coalesce((select array_agg(t.name order by t.name) from public.team_members tm join public.teams t on t.id = tm.team_id
                    where tm.member_id = m.id and t.archived_at is null), '{}'),
         m.created_at, i.updated_at
    from public.members m
    join public.api_ids i on i.workspace_id = m.workspace_id and i.kind = 'user' and i.ref = m.id
   where m.workspace_id = p_ws and m.removed_at is null
$$;

create function public.hv_billable_rates(p_ws uuid, p_member uuid)
  returns table (id uuid, int_id bigint, cents int, start_date date, end_date date, created_at timestamptz, updated_at timestamptz)
  language sql stable security invoker set search_path = ''
as $$
  select r.id, i.int_id, r.cents, r.effective_from,
         (lead(r.effective_from) over (order by r.effective_from) - 1),
         r.created_at, i.updated_at
    from public.member_rates r
    join public.api_ids i on i.workspace_id = r.workspace_id and i.kind = 'billable_rate' and i.ref = r.id
   where r.workspace_id = p_ws and r.member_id = p_member and r.kind = 'billable'
   order by r.effective_from
$$;

create function public.hv_clients(p_ws uuid)
  returns table (id uuid, int_id bigint, name text, is_active boolean, created_at timestamptz, updated_at timestamptz)
  language sql stable security invoker set search_path = ''
as $$
  select c.id, i.int_id, c.name, c.archived_at is null, c.created_at, i.updated_at
    from public.clients c
    join public.api_ids i on i.workspace_id = c.workspace_id and i.kind = 'client' and i.ref = c.id
   where c.workspace_id = p_ws
$$;

create function public.hv_projects(p_ws uuid)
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
  select p.id, i.int_id, p.name, p.type, p.client_id, ci.int_id, c.name,
         p.archived_at is null, p.open_to_all, p.starts_on, p.ends_on,
         b.budget_minutes, coalesce(b.monthly, false), b.rollover_months,
         money.fee_cents, money.rate_cents, money.monthly_fee_cents, app.can_edit_project(p.workspace_id, p.id),
         exists (select 1 from public.project_members pm where pm.project_id = p.id and pm.member_id = app.member_in(p_ws)),
         exists (select 1 from public.project_members pm where pm.project_id = p.id and pm.member_id = app.member_in(p_ws) and pm.is_manager),
         p.created_at, i.updated_at
    from public.projects p
    join public.clients c on c.id = p.client_id
    join public.api_ids i on i.workspace_id = p.workspace_id and i.kind = 'project' and i.ref = p.id
    join public.api_ids ci on ci.workspace_id = c.workspace_id and ci.kind = 'client' and ci.ref = c.id
    left join lateral app.hv_project_budget(p.id) b on true
    left join lateral app.hv_project_money(p.id) money on true
   where p.workspace_id = p_ws
$$;

create function public.hv_tasks(p_ws uuid)
  returns table (id uuid, int_id bigint, name text, billable_default boolean, is_default boolean, is_active boolean, created_at timestamptz, updated_at timestamptz)
  language sql stable security invoker set search_path = ''
as $$
  select t.id, i.int_id, t.name, t.billable_default, t.add_to_new_projects or t.is_standard, t.archived_at is null, t.created_at, i.updated_at
    from public.tasks t
    join public.api_ids i on i.workspace_id = t.workspace_id and i.kind = 'task' and i.ref = t.id
   where t.workspace_id = p_ws
$$;

-- A project's task list. hourly_rate_cents is the project rate under the fee rule.
create function public.hv_task_assignments(p_ws uuid)
  returns table (
    project_id uuid, task_id uuid, int_id bigint, project_int bigint, project_name text, task_int bigint, task_name text,
    is_active boolean, billable boolean, hourly_rate_cents int, created_at timestamptz, updated_at timestamptz
  )
  language sql stable security invoker set search_path = ''
as $$
  select pt.project_id, pt.task_id, i.int_id, pi.int_id, p.name, ti.int_id, t.name,
         t.archived_at is null and p.archived_at is null, coalesce(pt.billable, t.billable_default),
         (select money.rate_cents from app.hv_project_money(p.id) money),
         pt.created_at, i.updated_at
    from public.project_tasks pt
    join public.projects p on p.id = pt.project_id
    join public.tasks t on t.id = pt.task_id
    join public.api_ids i on i.workspace_id = pt.workspace_id and i.kind = 'task_assignment' and i.ref = pt.project_id and i.ref2 = pt.task_id
    join public.api_ids pi on pi.workspace_id = p.workspace_id and pi.kind = 'project' and pi.ref = p.id
    join public.api_ids ti on ti.workspace_id = t.workspace_id and ti.kind = 'task' and ti.ref = t.id
   where pt.workspace_id = p_ws
$$;

create function public.hv_user_assignments(p_ws uuid)
  returns table (
    project_id uuid, member_id uuid, int_id bigint, project_int bigint, project_name text, client_int bigint, client_name text,
    user_int bigint, user_name text, is_active boolean, is_project_manager boolean, has_own_rate boolean, hourly_rate_cents int,
    created_at timestamptz, updated_at timestamptz
  )
  language sql stable security invoker set search_path = ''
as $$
  select pm.project_id, pm.member_id, i.int_id, pi.int_id, p.name, ci.int_id, c.name,
         ui.int_id, coalesce(nullif(m.name, ''), 'Person'),
         p.archived_at is null and m.archived_at is null, pm.is_manager,
         exists (select 1 from public.project_member_rates r where r.project_id = pm.project_id and r.member_id = pm.member_id),
         app.hv_assignment_rate(pm.project_id, pm.member_id),
         pm.created_at, i.updated_at
    from public.project_members pm
    join public.projects p on p.id = pm.project_id
    join public.clients c on c.id = p.client_id
    join public.members m on m.id = pm.member_id
    join public.api_ids i on i.workspace_id = pm.workspace_id and i.kind = 'user_assignment' and i.ref = pm.project_id and i.ref2 = pm.member_id
    join public.api_ids pi on pi.workspace_id = p.workspace_id and pi.kind = 'project' and pi.ref = p.id
    join public.api_ids ci on ci.workspace_id = c.workspace_id and ci.kind = 'client' and ci.ref = c.id
    join public.api_ids ui on ui.workspace_id = m.workspace_id and ui.kind = 'user' and ui.ref = m.id
   where pm.workspace_id = p_ws and m.removed_at is null
$$;

create function public.hv_roles(p_ws uuid)
  returns table (id uuid, int_id bigint, name text, user_ints bigint[], is_active boolean, created_at timestamptz, updated_at timestamptz)
  language sql stable security invoker set search_path = ''
as $$
  select t.id, i.int_id, t.name,
         coalesce((select array_agg(ui.int_id order by ui.int_id) from public.team_members tm
                     join public.api_ids ui on ui.workspace_id = tm.workspace_id and ui.kind = 'user' and ui.ref = tm.member_id
                    where tm.team_id = t.id), '{}'),
         t.archived_at is null, t.created_at, i.updated_at
    from public.teams t
    join public.api_ids i on i.workspace_id = t.workspace_id and i.kind = 'role' and i.ref = t.id
   where t.workspace_id = p_ws
$$;

-- Time entries and running timers, newest date first, with the filters of GET /v2/time_entries.
-- A running timer is one row with is_running true, its start in timer_started_at and no minutes.
-- total_count counts every matching row.
create function public.hv_time_entries(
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
  rows as (
    select e.id as ref, e.entry_date as spent_date, e.member_id, e.project_id, e.task_id, e.minutes, e.note,
           e.starts_at, e.ends_at, e.billable, e.asana_task_gid, e.asana_task_name, false as is_running,
           null::timestamptz as timer_started_at, app.hv_entry_rate(e.id) as rate, e.created_at, e.updated_at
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
    union all
    select t.api_ref, (t.started_at at time zone (select timezone from tz))::date, t.member_id, t.project_id, t.task_id,
           null::int, t.note, t.started_at, null, coalesce(pt.billable, tk.billable_default), t.asana_task_gid, t.asana_task_name,
           true, t.started_at, null::int, t.created_at, coalesce(ti.updated_at, t.created_at)
      from public.timers t
      join public.tasks tk on tk.id = t.task_id
      left join public.project_tasks pt on pt.project_id = t.project_id and pt.task_id = t.task_id
      left join public.api_ids ti on ti.workspace_id = t.workspace_id and ti.kind = 'time_entry' and ti.ref = t.api_ref
     where t.workspace_id = p_ws
       and (p_running is null or p_running = true)
       and (p_ref is null or t.api_ref = p_ref)
       and (p_member is null or t.member_id = p_member)
       and (p_project is null or t.project_id = p_project)
       and (p_task is null or t.task_id = p_task)
       and (p_external is null or t.asana_task_gid = p_external)
       and (p_updated_since is null or coalesce(ti.updated_at, t.created_at) >= p_updated_since)
  ),
  shaped as (
    select r.*, i.int_id, m.name as user_name, ui.int_id as user_int,
           c.name as client_name, ci.int_id as client_int, p.name as project_name, pi.int_id as project_int,
           tk.name as task_name, tki.int_id as task_int,
           uai.int_id as ua_int, pm.is_manager as ua_is_manager, (pm.project_id is not null and m.archived_at is null) as ua_active,
           case when pm.project_id is null then null else app.hv_assignment_rate(r.project_id, r.member_id) end as ua_rate,
           pm.created_at as ua_created_at, uai.updated_at as ua_updated_at,
           tai.int_id as ta_int, coalesce(pt.billable, tk.billable_default) as ta_billable, (tk.archived_at is null) as ta_active,
           case when pt.project_id is null then null else (select money.rate_cents from app.hv_project_money(r.project_id) money) end as ta_rate,
           pt.created_at as ta_created_at, tai.updated_at as ta_updated_at,
           (select b.budget_minutes is not null from app.hv_project_budget(r.project_id) b) as budgeted,
           app.hv_month_locked(p_ws, r.spent_date) as is_locked
      from rows r
      join public.api_ids i on i.workspace_id = p_ws and i.kind = 'time_entry' and i.ref = r.ref
      join public.members m on m.id = r.member_id
      join public.api_ids ui on ui.workspace_id = p_ws and ui.kind = 'user' and ui.ref = m.id
      join public.projects p on p.id = r.project_id
      join public.api_ids pi on pi.workspace_id = p_ws and pi.kind = 'project' and pi.ref = p.id
      join public.clients c on c.id = p.client_id
      join public.api_ids ci on ci.workspace_id = p_ws and ci.kind = 'client' and ci.ref = c.id
      join public.tasks tk on tk.id = r.task_id
      join public.api_ids tki on tki.workspace_id = p_ws and tki.kind = 'task' and tki.ref = tk.id
      left join public.project_members pm on pm.project_id = r.project_id and pm.member_id = r.member_id
      left join public.api_ids uai on uai.workspace_id = p_ws and uai.kind = 'user_assignment' and uai.ref = r.project_id and uai.ref2 = r.member_id
      left join public.project_tasks pt on pt.project_id = r.project_id and pt.task_id = r.task_id
      left join public.api_ids tai on tai.workspace_id = p_ws and tai.kind = 'task_assignment' and tai.ref = r.project_id and tai.ref2 = r.task_id
     where (p_client is null or p.client_id = p_client)
       -- Nothing is billed or approved here: is_billed=true and approval_status other than
       -- unsubmitted match no entry.
       and (p_billed is null or p_billed = false)
       and (p_approval is null or p_approval = 'unsubmitted')
  )
  select s.ref, s.int_id, s.spent_date, s.member_id, s.user_int, coalesce(nullif(s.user_name, ''), 'Person'),
         s.client_int, s.client_name, s.project_id, s.project_int, s.project_name, s.task_id, s.task_int, s.task_name,
         s.ua_int, s.ua_is_manager, s.ua_active, s.ua_rate, s.ua_created_at, s.ua_updated_at,
         s.ta_int, s.ta_billable, s.ta_active, s.ta_rate, s.ta_created_at, s.ta_updated_at,
         s.minutes, s.note, s.starts_at, s.ends_at, s.billable, s.is_locked,
         s.asana_task_gid, s.asana_task_name, s.is_running, s.timer_started_at,
         coalesce(s.budgeted, false), s.rate, s.created_at, s.updated_at,
         count(*) over ()
    from shaped s
   order by s.spent_date desc, s.created_at desc, s.int_id desc
   limit greatest(least(p_limit, 2000), 0) offset greatest(p_offset, 0)
$$;

-- Hours and billable amounts by client, project, task or person for GET /v2/reports/time/*.
-- billable_cent_minutes is null for a row the caller may not see money for.
create function public.hv_time_report(p_ws uuid, p_from date, p_to date, p_group text)
  returns table (
    key_id uuid, key_int bigint, key_name text, client_int bigint, client_name text,
    minutes bigint, billable_minutes bigint, billable_cent_minutes numeric, money_hidden boolean
  )
  language sql stable security invoker set search_path = ''
as $$
  with e as (
    select x.*, p.client_id, app.hv_entry_rate(x.id) as rate, app.can_edit_project(x.workspace_id, x.project_id) as sees_money
      from public.time_entries x
      join public.projects p on p.id = x.project_id
     where x.workspace_id = p_ws and x.entry_date between p_from and p_to
  ),
  k as (
    select case p_group when 'clients' then e.client_id when 'projects' then e.project_id when 'tasks' then e.task_id else e.member_id end as key_id,
           e.*
      from e
  )
  select k.key_id,
         (select i.int_id from public.api_ids i where i.workspace_id = p_ws and i.ref = k.key_id
            and i.kind = case p_group when 'clients' then 'client' when 'projects' then 'project' when 'tasks' then 'task' else 'user' end),
         case p_group
           when 'clients' then (select c.name from public.clients c where c.id = k.key_id)
           when 'projects' then (select p.name from public.projects p where p.id = k.key_id)
           when 'tasks' then (select t.name from public.tasks t where t.id = k.key_id)
           else (select coalesce(nullif(m.name, ''), 'Person') from public.members m where m.id = k.key_id)
         end,
         case when p_group = 'projects' then (select i.int_id from public.api_ids i where i.workspace_id = p_ws and i.kind = 'client' and i.ref = min(k.client_id::text)::uuid) end,
         case when p_group = 'projects' then (select c.name from public.clients c where c.id = min(k.client_id::text)::uuid) end,
         sum(k.minutes)::bigint,
         sum(k.minutes) filter (where k.billable)::bigint,
         sum(k.minutes::numeric * coalesce(k.rate, 0)) filter (where k.billable),
         bool_or(not k.sees_money)
    from k
   group by k.key_id
$$;

-- Projects with a budget for GET /v2/reports/project_budget: minutes used to date (a retainer:
-- this month).
create function public.hv_project_budget_report(p_ws uuid)
  returns table (project_id uuid, minutes_used bigint)
  language sql stable security invoker set search_path = ''
as $$
  select p.id,
         coalesce((select sum(e.minutes) from public.time_entries e
                    where e.project_id = p.id
                      and (p.type <> 'retainer' or e.entry_date >= date_trunc('month', current_date)::date)), 0)::bigint
    from public.projects p
   where p.workspace_id = p_ws
$$;

grant execute on function
  public.hv_int(uuid, text, uuid, uuid), public.hv_company(uuid), public.hv_users(uuid), public.hv_billable_rates(uuid, uuid),
  public.hv_clients(uuid), public.hv_projects(uuid), public.hv_tasks(uuid), public.hv_task_assignments(uuid),
  public.hv_user_assignments(uuid), public.hv_roles(uuid),
  public.hv_time_entries(uuid, date, date, uuid, uuid, uuid, uuid, text, boolean, boolean, text, timestamptz, uuid, int, int),
  public.hv_time_report(uuid, date, date, text), public.hv_project_budget_report(uuid)
to authenticated;
revoke execute on function
  public.hv_int(uuid, text, uuid, uuid), public.hv_company(uuid), public.hv_users(uuid), public.hv_billable_rates(uuid, uuid),
  public.hv_clients(uuid), public.hv_projects(uuid), public.hv_tasks(uuid), public.hv_task_assignments(uuid),
  public.hv_user_assignments(uuid), public.hv_roles(uuid),
  public.hv_time_entries(uuid, date, date, uuid, uuid, uuid, uuid, text, boolean, boolean, text, timestamptz, uuid, int, int),
  public.hv_time_report(uuid, date, date, text), public.hv_project_budget_report(uuid)
from anon;
