-- Self-serve deletion: a workspace, a person in a workspace, and an account. Also the
-- installation administrators who manage workspace creation (0039) without SQL.
--
-- 1. Workspace deletion is scheduled. An owner asks; the workspace is read-only for everyone from
--    that moment (the trigger block_pending_deletion on every workspace table refuses writes made
--    with a person's session); any owner can cancel during the grace period of 7 days; then the
--    daily job (or an owner's "Delete now") deletes every row of the workspace. Server code removes
--    the workspace's logo files and revokes Google Calendar tokens before the rows go.
-- 2. Removing a person anonymizes their member row (name, email, photo, login link and Harvest id
--    cleared) and deletes their personal rows. Their entries stay unless an owner chooses to delete
--    them too. Each remaining entry keeps the billable and cost rate stored on it: the rate triggers
--    do not run while app.importing is 'on'.
-- 3. Account deletion is scheduled the same way. At the due date each membership is removed with
--    the entries kept, a workspace where the person is the only active member is deleted, and server
--    code deletes the auth user.
-- 4. app.deletion_log keeps one row per deletion with no names, emails or content: the kind, a
--    salted hash of the workspace slug, counts and two dates.
-- 5. app.install_admins lists the installation administrators, written only by the service role
--    (synchronized from INSTALL_ADMIN_EMAILS). Each installation function checks the caller's
--    confirmed email against it; it never takes the caller's identity from an argument.
--
-- Recent sign-in: the functions that request or carry out a deletion read the "amr" claim of the
-- caller's access token, which Supabase Auth sets to the time of the sign-in itself (refreshing the
-- token keeps it), and refuse when it is older than 15 minutes.

----------------------------------------------------------------------------------------------
-- Columns and tables
----------------------------------------------------------------------------------------------

-- deletion_requested_by is the members.id of the owner who asked. No foreign key: the workspace is
-- read-only while it is set, so the row cannot be removed meanwhile, and a key from workspaces to
-- members would make the workspace's own cascade update the row it is deleting.
alter table public.workspaces
  add column deletion_requested_at timestamptz,
  add column deletion_requested_by uuid,
  add column deletion_due_at timestamptz,
  add constraint workspaces_deletion_pair_check check ((deletion_requested_at is null) = (deletion_due_at is null));

-- removed_at: the row was anonymized by a removal. removed_email_hash: a salted hash of the removed
-- address, kept only when one of the workspace's automatic-joining domains matches it, so signing
-- in again does not add the person back (claim_memberships below).
alter table public.members
  add column removed_at timestamptz,
  add column removed_email_hash text;

-- A random salt for the hashes above and in app.deletion_log, made once per installation.
alter table app.install_settings
  add column deletion_salt text not null
    default (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''));

create table app.deletion_log (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('workspace', 'member', 'account')),
  workspace_slug_hash text,
  counts jsonb not null default '{}' check (jsonb_typeof(counts) = 'object'),
  requested_at timestamptz,
  executed_at timestamptz not null default now()
);

-- One row per scheduled account deletion. workspace_ids: the workspaces scheduled for deletion with
-- the account, because the person is their only active member.
create table app.account_deletions (
  user_id uuid primary key references auth.users (id) on delete cascade,
  requested_at timestamptz not null default now(),
  due_at timestamptz not null,
  workspace_ids uuid[] not null default '{}'
);

create table app.install_admins (
  email citext primary key,
  added_at timestamptz not null default now()
);

revoke all on app.deletion_log, app.account_deletions, app.install_admins from public, anon, authenticated;
grant select on app.deletion_log to service_role;

----------------------------------------------------------------------------------------------
-- Helpers
----------------------------------------------------------------------------------------------

create function app.deletion_grace() returns interval
  language sql immutable set search_path = ''
as $$ select interval '7 days' $$;

create function app.salted_hash(value text) returns text
  language sql stable security definer set search_path = ''
as $$
  select encode(
    sha256(convert_to(coalesce((select s.deletion_salt from app.install_settings s where s.id), '') || ':' || value, 'UTF8')),
    'hex'
  )
$$;

create function app.workspace_is_pending(ws uuid) returns boolean
  language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.workspaces w where w.id = ws and w.deletion_requested_at is not null)
$$;

-- True when the caller's current session signed in within the last 15 minutes. Supabase Auth
-- writes amr = [{ "method": ..., "timestamp": <unix seconds> }] into the access token.
create function app.recent_sign_in() returns boolean
  language sql stable set search_path = ''
as $$
  select coalesce((
    select max((a ->> 'timestamp')::bigint)
      from jsonb_array_elements(
        case when jsonb_typeof(auth.jwt() -> 'amr') = 'array' then auth.jwt() -> 'amr' else '[]'::jsonb end
      ) a
     where (a ->> 'timestamp') ~ '^\d+$'
  ), 0) >= extract(epoch from now() - interval '15 minutes')
$$;

create function app.require_recent_sign_in() returns void
  language plpgsql stable set search_path = ''
as $$
begin
  if not app.recent_sign_in() then
    raise exception 'Sign in again to confirm. For a deletion, the sign-in must be less than 15 minutes old.'
      using errcode = '42501', hint = 'reauth';
  end if;
end
$$;

-- Whitespace runs as one space, trimmed.
create function app.squish(value text) returns text
  language sql immutable set search_path = ''
as $$ select btrim(regexp_replace(coalesce(value, ''), '\s+', ' ', 'g')) $$;

-- What deleting the workspace removes, as counts.
create function app.workspace_counts(ws uuid) returns jsonb
  language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'people', (select count(*) from public.members m where m.workspace_id = ws and m.archived_at is null),
    'people_all', (select count(*) from public.members m where m.workspace_id = ws),
    'clients', (select count(*) from public.clients c where c.workspace_id = ws),
    'projects', (select count(*) from public.projects p where p.workspace_id = ws),
    'entries', (select count(*) from public.time_entries e where e.workspace_id = ws),
    'minutes', (select coalesce(sum(e.minutes), 0) from public.time_entries e where e.workspace_id = ws),
    'first_entry', (select min(e.entry_date) from public.time_entries e where e.workspace_id = ws),
    'last_entry', (select max(e.entry_date) from public.time_entries e where e.workspace_id = ws),
    'logos', (select count(*) from public.clients c where c.workspace_id = ws and c.logo_path is not null)
             + (select count(*) from public.workspaces w where w.id = ws and w.logo_path is not null)
  )
$$;

----------------------------------------------------------------------------------------------
-- Read-only while a deletion is scheduled
----------------------------------------------------------------------------------------------

-- before insert, update or delete on each workspace table: refuses the change while the workspace
-- is scheduled for deletion, when it is made with a person's session (auth.uid() is set, also
-- inside security definer functions). Server jobs with the secret key, and the deletion functions
-- below (app.deletion_op = 'on'), are not refused.
create function app.block_pending_deletion() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  v_ws uuid;
begin
  if coalesce(current_setting('app.deletion_op', true), '') = 'on' or auth.uid() is null then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  if tg_table_name = 'workspaces' then
    v_ws := case when tg_op = 'DELETE' then old.id else new.id end;
  elsif tg_op = 'DELETE' then
    v_ws := (to_jsonb(old) ->> 'workspace_id')::uuid;
  else
    v_ws := (to_jsonb(new) ->> 'workspace_id')::uuid;
  end if;

  if app.workspace_is_pending(v_ws) then
    raise exception 'This workspace is scheduled for deletion and is read-only. An owner can cancel the deletion in Settings.'
      using errcode = 'P0001', hint = 'workspace_pending_deletion';
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end
$$;

revoke execute on function app.block_pending_deletion() from public;

-- Every table with a workspace_id column, and workspaces itself. A test checks that each such
-- table has this trigger, so a table added later without it fails the test suite.
do $$
declare
  t record;
begin
  for t in
    select c.table_name
      from information_schema.columns c
      join information_schema.tables tb
        on tb.table_schema = c.table_schema and tb.table_name = c.table_name
     where c.table_schema = 'public'
       and c.column_name = 'workspace_id'
       and tb.table_type = 'BASE TABLE'
    union
    select 'workspaces'
  loop
    execute format('drop trigger if exists block_pending_deletion on public.%I', t.table_name);
    execute format(
      'create trigger block_pending_deletion before insert or update or delete on public.%I
         for each row execute function app.block_pending_deletion()', t.table_name);
  end loop;
end;
$$;

-- before insert or update on workspaces: the deletion columns change only inside the deletion
-- functions below, which set app.deletion_op for their own transaction. Without this, the
-- owner and admin update policy would let a person set, clear or backdate them directly and skip
-- the typed confirmation and the sign-in check.
create function app.guard_deletion_columns() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if coalesce(current_setting('app.deletion_op', true), '') = 'on' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.deletion_requested_at is not null or new.deletion_requested_by is not null or new.deletion_due_at is not null then
      raise exception 'A workspace is scheduled for deletion only from Settings.' using errcode = '42501';
    end if;
  elsif (new.deletion_requested_at, new.deletion_requested_by, new.deletion_due_at)
        is distinct from (old.deletion_requested_at, old.deletion_requested_by, old.deletion_due_at) then
    raise exception 'A workspace is scheduled for deletion only from Settings.' using errcode = '42501';
  end if;
  return new;
end
$$;

revoke execute on function app.guard_deletion_columns() from public;

create trigger guard_deletion_columns before insert or update on public.workspaces
  for each row execute function app.guard_deletion_columns();

-- Same as 0021, plus: deleting the entries of a workspace that is being deleted is allowed in
-- closed months. app.deleting_workspace holds that workspace's id only inside
-- app.execute_workspace_deletion.
create or replace function app.block_locked_month() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and current_setting('app.deleting_workspace', true) = old.workspace_id::text then
    return old;
  end if;
  if tg_op = 'UPDATE' and app.task_remap_on()
     and (new.workspace_id, new.member_id, new.project_id, new.entry_date, new.minutes, new.note,
          new.starts_at, new.ends_at, new.billable, new.source, new.harvest_id, new.updated_at)
       is not distinct from
         (old.workspace_id, old.member_id, old.project_id, old.entry_date, old.minutes, old.note,
          old.starts_at, old.ends_at, old.billable, old.source, old.harvest_id, old.updated_at) then
    return new;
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

-- Same as 0009, plus: a removed person whose address matches one of the workspace's automatic
-- joining domains is not added back by that domain (members.removed_email_hash).
create or replace function app.claim_memberships() returns integer
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_name text;
  v_full_name text;
  v_avatar text;
  v_meta jsonb;
  v_domain text;
  v_linked integer;
  v_added integer;
begin
  if v_uid is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;

  select u.email,
         coalesce(nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''), split_part(u.email, '@', 1)),
         coalesce(u.raw_user_meta_data, '{}'::jsonb)
    into v_email, v_name, v_meta
  from auth.users u
  where u.id = v_uid and u.email_confirmed_at is not null and u.email is not null;

  if v_email is null then
    return 0;
  end if;

  v_domain := lower(substring(v_email from '@([^@]+)$'));

  update public.members m
     set user_id = v_uid
   where lower(m.email::text) = lower(v_email)
     and m.user_id is null
     and m.archived_at is null
     and not exists (
       select 1 from public.members o
        where o.workspace_id = m.workspace_id and o.user_id = v_uid
     );
  get diagnostics v_linked = row_count;

  -- Domain joins get role 'member' only.
  insert into public.members (workspace_id, user_id, email, name, role)
  select d.workspace_id, v_uid, lower(v_email), v_name, 'member'
    from (select distinct wd.workspace_id from public.workspace_domains wd
           where lower(wd.domain) = v_domain) d
   where not exists (
     select 1 from public.members m
      where m.workspace_id = d.workspace_id
        and (lower(m.email::text) = lower(v_email)
             or m.user_id = v_uid
             or m.removed_email_hash = app.salted_hash(lower(v_email)))
   )
  on conflict do nothing;
  get diagnostics v_added = row_count;

  -- Profile photo: the first of avatar_url and picture that is an https URL.
  select c.v into v_avatar
    from (values (1, btrim(v_meta ->> 'avatar_url')), (2, btrim(v_meta ->> 'picture'))) as c(i, v)
   where c.v is not null
     and length(c.v) <= 2048
     and c.v ~ '^https://[^[:space:]"''<>\\]+$'
   order by c.i
   limit 1;

  if v_avatar is not null then
    update public.members m
       set avatar_url = v_avatar
     where m.user_id = v_uid and m.avatar_url is distinct from v_avatar;
  end if;

  v_full_name := nullif(btrim(coalesce(v_meta ->> 'full_name', '')), '');
  if v_full_name is not null then
    update public.members m
       set name = left(v_full_name, 200)
     where m.user_id = v_uid and btrim(m.name) = '';
  end if;

  return v_linked + v_added;
end
$$;

-- Signing in links and updates the person's member rows even in a workspace scheduled for
-- deletion, so sign-in keeps working there.
create or replace function public.claim_memberships() returns integer
  language plpgsql volatile security invoker set search_path = ''
as $$
declare
  v_n integer;
begin
  perform set_config('app.deletion_op', 'on', true);
  v_n := app.claim_memberships();
  perform set_config('app.deletion_op', '', true);
  return v_n;
end
$$;

----------------------------------------------------------------------------------------------
-- Deleting a workspace
----------------------------------------------------------------------------------------------

-- Deletes every row of the workspace and logs the deletion. Returns the counts, or null when the
-- workspace no longer exists (running it again changes nothing). Server code removes the logo files
-- and revokes calendar tokens first.
create function app.execute_workspace_deletion(ws uuid) returns jsonb
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_slug text;
  v_requested timestamptz;
  v_counts jsonb;
begin
  select w.slug, w.deletion_requested_at into v_slug, v_requested
    from public.workspaces w where w.id = ws for update;
  if not found then
    return null;
  end if;

  v_counts := app.workspace_counts(ws);
  insert into app.deletion_log (kind, workspace_slug_hash, counts, requested_at)
  values ('workspace', app.salted_hash(v_slug), v_counts, coalesce(v_requested, now()));

  perform set_config('app.deletion_op', 'on', true);
  perform set_config('app.importing', 'on', true);
  perform set_config('app.deleting_workspace', ws::text, true);

  -- Explicit order first, so no trigger writes a row for a parent that the same statement deletes:
  -- entries (closed months included), month locks, team access, then everything else by cascade.
  update public.workspaces set notice_team_id = null where id = ws;
  delete from public.time_entries where workspace_id = ws;
  delete from public.month_locks where workspace_id = ws;
  delete from public.team_members where workspace_id = ws;
  delete from public.project_teams where workspace_id = ws;
  delete from public.project_members where workspace_id = ws;
  delete from public.workspaces where id = ws;

  perform set_config('app.deleting_workspace', '', true);
  perform set_config('app.importing', '', true);
  perform set_config('app.deletion_op', '', true);
  return v_counts;
end
$$;

-- The caller must be an active owner of ws.
create function app.require_owner(ws uuid) returns void
  language plpgsql stable security definer set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  if app.role_in(ws) is distinct from 'owner' then
    raise exception 'Only an owner can delete the workspace.' using errcode = '42501';
  end if;
end
$$;

-- Counts for the deletion dialog. Owner only.
create function public.workspace_deletion_summary(ws uuid) returns jsonb
  language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_owner(ws);
  return app.workspace_counts(ws) || jsonb_build_object('recent_sign_in', app.recent_sign_in());
end
$$;

-- Schedules the deletion. The typed name must match the workspace name.
create function public.request_workspace_deletion(ws uuid, confirm_name text) returns timestamptz
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_name text;
  v_pending timestamptz;
  v_due timestamptz := now() + app.deletion_grace();
begin
  perform app.require_owner(ws);
  select w.name, w.deletion_requested_at into v_name, v_pending from public.workspaces w where w.id = ws;
  if v_pending is not null then
    raise exception 'This workspace is already scheduled for deletion.' using errcode = 'P0001';
  end if;
  if app.squish(confirm_name) <> app.squish(v_name) then
    raise exception 'Type the workspace name exactly as shown to confirm.' using errcode = '22023';
  end if;
  perform app.require_recent_sign_in();

  perform set_config('app.deletion_op', 'on', true);
  update public.workspaces
     set deletion_requested_at = now(), deletion_requested_by = app.member_in(ws), deletion_due_at = v_due
   where id = ws;
  perform set_config('app.deletion_op', '', true);
  return v_due;
end
$$;

-- Cancels a scheduled deletion. Any owner.
create function public.cancel_workspace_deletion(ws uuid) returns void
  language plpgsql volatile security definer set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  if app.role_in(ws) is distinct from 'owner' then
    raise exception 'Only an owner can cancel the deletion.' using errcode = '42501';
  end if;
  if not app.workspace_is_pending(ws) then
    raise exception 'This workspace is not scheduled for deletion.' using errcode = 'P0001';
  end if;
  if exists (select 1 from app.account_deletions a where ws = any (a.workspace_ids)) then
    raise exception 'This workspace is deleted with an account. That person cancels by signing in again.'
      using errcode = 'P0001';
  end if;
  perform set_config('app.deletion_op', 'on', true);
  update public.workspaces
     set deletion_requested_at = null, deletion_requested_by = null, deletion_due_at = null
   where id = ws;
  perform set_config('app.deletion_op', '', true);
end
$$;

-- "Delete now": checks, with the caller's session, that an owner may delete the scheduled
-- workspace at once. Server code then removes the files and calls execute_workspace_deletion with
-- the secret key.
create function public.check_workspace_delete_now(ws uuid, confirm_name text) returns boolean
  language plpgsql stable security definer set search_path = ''
as $$
declare
  v_name text;
begin
  perform app.require_owner(ws);
  if not app.workspace_is_pending(ws) then
    raise exception 'Schedule the deletion first.' using errcode = 'P0001';
  end if;
  select w.name into v_name from public.workspaces w where w.id = ws;
  if app.squish(confirm_name) <> app.squish(v_name) then
    raise exception 'Type the workspace name exactly as shown to confirm.' using errcode = '22023';
  end if;
  perform app.require_recent_sign_in();
  return true;
end
$$;

-- For the daily job (secret key only): workspaces whose grace period is over, except those deleted
-- with an account (the account job deletes them).
create function public.due_workspace_deletions() returns table (id uuid)
  language sql stable security definer set search_path = ''
as $$
  select w.id from public.workspaces w
   where w.deletion_due_at is not null and w.deletion_due_at <= now()
     and not exists (select 1 from app.account_deletions a where w.id = any (a.workspace_ids))
   order by w.deletion_due_at
$$;

create function public.execute_workspace_deletion(ws uuid) returns jsonb
  language sql volatile security definer set search_path = ''
as $$ select app.execute_workspace_deletion(ws) $$;

-- For the server before a deletion (secret key only): the members of ws with a stored calendar
-- connection, whose Google tokens it revokes.
create function public.workspace_calendar_members(ws uuid) returns table (member_id uuid)
  language sql stable security definer set search_path = ''
as $$ select c.member_id from public.calendar_connections c where c.workspace_id = ws $$;

----------------------------------------------------------------------------------------------
-- Removing a person
----------------------------------------------------------------------------------------------

-- Anonymizes a member row and deletes the person's personal rows in that workspace; with
-- mode 'delete' also their entries. No permission checks: callers check first. Returns counts.
create function app.remove_member_core(ws uuid, member uuid, mode text) returns jsonb
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  t public.members;
  v_slug text;
  v_entries integer;
  v_minutes bigint;
  v_hash text;
  v_uid text;
begin
  select * into t from public.members m where m.id = member and m.workspace_id = ws for update;
  if not found then
    return null;
  end if;
  select w.slug into v_slug from public.workspaces w where w.id = ws;
  select count(*), coalesce(sum(e.minutes), 0) into v_entries, v_minutes
    from public.time_entries e where e.member_id = member;
  v_uid := t.user_id::text;

  -- No rate recalculation: each remaining entry keeps its stored rates.
  perform set_config('app.importing', 'on', true);

  if mode = 'delete' then
    delete from public.time_entries e where e.member_id = member;
  end if;

  delete from public.member_prefs p where p.member_id = member;
  delete from public.member_table_prefs p where p.member_id = member;
  delete from public.timers x where x.member_id = member;
  delete from public.calendar_events x where x.member_id = member;
  delete from public.calendar_rules x where x.member_id = member;
  delete from public.calendar_connections x where x.member_id = member;
  delete from public.notice_reads x where x.member_id = member;
  delete from public.member_rates x where x.member_id = member;
  delete from public.team_members x where x.member_id = member;
  delete from public.project_member_rates x where x.member_id = member;
  delete from public.project_members x where x.member_id = member;
  delete from app.task_standardization_timers x where x.member_id = member;
  update public.assistant_usage u set member_id = null where u.member_id = member;

  -- Audit details that name the account or the address lose those keys.
  update public.audit_log a
     set detail = (
       select coalesce(jsonb_object_agg(e.k, e.v), '{}'::jsonb)
         from jsonb_each(a.detail) e(k, v)
        where (e.v #>> '{}') is null
           or (lower(e.v #>> '{}') <> lower(t.email::text) and (v_uid is null or (e.v #>> '{}') <> v_uid))
     )
   where a.workspace_id = ws
     and ((v_uid is not null and a.detail::text like '%' || v_uid || '%')
          or lower(a.detail::text) like '%' || lower(t.email::text) || '%');

  if exists (
    select 1 from public.workspace_domains d
     where d.workspace_id = ws and lower(d.domain) = lower(substring(t.email::text from '@([^@]+)$'))
  ) then
    v_hash := app.salted_hash(lower(t.email::text));
  end if;

  update public.members m
     set name = 'Removed person',
         email = 'removed-' || m.id::text || '@removed.invalid',
         avatar_url = null,
         user_id = null,
         harvest_id = null,
         role = 'member',
         tracks_time = false,
         archived_at = coalesce(m.archived_at, now()),
         removed_at = now(),
         removed_email_hash = v_hash
   where m.id = member;

  perform set_config('app.importing', '', true);

  insert into app.deletion_log (kind, workspace_slug_hash, counts, requested_at)
  values ('member', app.salted_hash(v_slug),
          jsonb_build_object('mode', mode,
                             'entries_deleted', case when mode = 'delete' then v_entries else 0 end,
                             'minutes_deleted', case when mode = 'delete' then v_minutes else 0 end,
                             'entries_kept', case when mode = 'delete' then 0 else v_entries end),
          now());

  return jsonb_build_object('entries', v_entries, 'minutes', v_minutes, 'mode', mode);
end
$$;

-- What removing the person changes, for the dialog. Owner, admin, or the person themselves.
create function public.member_removal_summary(ws uuid, member uuid) returns jsonb
  language plpgsql stable security definer set search_path = ''
as $$
declare
  v_role public.member_role := app.role_in(ws);
  v_me uuid := app.member_in(ws);
  t public.members;
begin
  if auth.uid() is null or v_role is null then
    raise exception 'You do not have permission to change this.' using errcode = '42501';
  end if;
  select * into t from public.members m where m.id = member and m.workspace_id = ws;
  if not found or t.removed_at is not null then
    raise exception 'That person is no longer in the workspace.' using errcode = 'P0001';
  end if;
  if t.id is distinct from v_me and v_role not in ('owner', 'admin') then
    raise exception 'Only an owner or admin can remove a person.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'name', t.name,
    'role', t.role,
    'self', t.id = v_me,
    'entries', (select count(*) from public.time_entries e where e.member_id = member),
    'minutes', (select coalesce(sum(e.minutes), 0) from public.time_entries e where e.member_id = member),
    'closed_months', coalesce((
      select jsonb_agg(x.month order by x.month) from (
        select distinct date_trunc('month', e.entry_date)::date as month
          from public.time_entries e
          join public.month_locks l on l.workspace_id = e.workspace_id and l.month = date_trunc('month', e.entry_date)::date
         where e.member_id = member
      ) x), '[]'::jsonb),
    'last_owner', t.role = 'owner' and t.archived_at is null and not exists (
      select 1 from public.members o
       where o.workspace_id = ws and o.id <> t.id and o.role = 'owner' and o.archived_at is null and o.user_id is not null
    ),
    'pending', app.workspace_is_pending(ws)
  );
end
$$;

-- Removes a person from ws, or the caller themselves ("Leave workspace").
--   mode 'keep':   anonymize and keep their entries. Owner, admin, or the person.
--   mode 'delete': also delete their entries and money rows. Owner only; refused while any of
--                  their entries is in a closed month; confirm_name must match their name.
-- An admin cannot remove an owner, and the last active owner cannot be removed or leave.
create function public.remove_member(ws uuid, member uuid, mode text, confirm_name text default null) returns jsonb
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_role public.member_role := app.role_in(ws);
  v_me uuid := app.member_in(ws);
  t public.members;
  v_closed integer;
begin
  if auth.uid() is null or v_role is null then
    raise exception 'You do not have permission to change this.' using errcode = '42501';
  end if;
  if mode is null or mode not in ('keep', 'delete') then
    raise exception 'Choose whether to keep or delete their time.' using errcode = '22023';
  end if;
  select * into t from public.members m where m.id = member and m.workspace_id = ws for update;
  if not found or t.removed_at is not null then
    raise exception 'That person is no longer in the workspace.' using errcode = 'P0001';
  end if;
  if t.id is distinct from v_me and v_role not in ('owner', 'admin') then
    raise exception 'Only an owner or admin can remove a person.' using errcode = '42501';
  end if;
  if t.role = 'owner' and v_role <> 'owner' then
    raise exception 'Only an owner can remove an owner.' using errcode = '42501';
  end if;
  if mode = 'delete' and v_role <> 'owner' then
    raise exception 'Only an owner can delete a person''s time.' using errcode = '42501';
  end if;
  if app.workspace_is_pending(ws) then
    raise exception 'This workspace is scheduled for deletion and is read-only. An owner can cancel the deletion in Settings.'
      using errcode = 'P0001', hint = 'workspace_pending_deletion';
  end if;
  if t.role = 'owner' and t.archived_at is null and not exists (
    select 1 from public.members o
     where o.workspace_id = ws and o.id <> t.id and o.role = 'owner' and o.archived_at is null and o.user_id is not null
  ) then
    raise exception 'Make someone else an owner first.' using errcode = 'P0001';
  end if;
  if mode = 'delete' then
    if app.squish(confirm_name) <> app.squish(t.name) then
      raise exception 'Type the person''s name exactly as shown to confirm.' using errcode = '22023';
    end if;
    select count(*) into v_closed
      from public.time_entries e
     where e.member_id = member and app.month_is_locked(e.workspace_id, e.entry_date);
    if v_closed > 0 then
      raise exception '% of their entries are in closed months. Reopen those months first, or keep their time.', v_closed
        using errcode = 'P0001';
    end if;
  end if;
  return app.remove_member_core(ws, member, mode);
end
$$;

-- For the server before a removal (secret key only): true when the member has a stored calendar
-- connection in ws.
create function public.member_has_calendar(ws uuid, member uuid) returns boolean
  language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.calendar_connections c where c.workspace_id = ws and c.member_id = member) $$;

----------------------------------------------------------------------------------------------
-- Deleting an account
----------------------------------------------------------------------------------------------

-- For each workspace the user is an active member of: 'delete_workspace' when nobody else is an
-- active member, 'blocked' when they are its only active owner who can sign in and others remain,
-- otherwise 'remove' (anonymized, entries kept).
create function app.account_plan(p_user uuid) returns jsonb
  language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(x order by x ->> 'name'), '[]'::jsonb) from (
    select jsonb_build_object(
      'workspace_id', w.id,
      'name', w.name,
      'slug', w.slug,
      'role', m.role,
      'member_id', m.id,
      'others', o.others,
      'entries', (select count(*) from public.time_entries e where e.member_id = m.id),
      'minutes', (select coalesce(sum(e.minutes), 0) from public.time_entries e where e.member_id = m.id),
      'pending', w.deletion_requested_at is not null,
      'action', case
        when o.others = 0 then 'delete_workspace'
        when m.role = 'owner' and o.other_owners = 0 then 'blocked'
        else 'remove'
      end
    ) as x
    from public.members m
    join public.workspaces w on w.id = m.workspace_id
    cross join lateral (
      select count(*) filter (where true) as others,
             count(*) filter (where n.role = 'owner' and n.user_id is not null) as other_owners
        from public.members n
       where n.workspace_id = m.workspace_id and n.id <> m.id and n.archived_at is null
    ) o
    where m.user_id = p_user and m.archived_at is null
  ) s
$$;

create function public.account_deletion_plan() returns jsonb
  language plpgsql stable security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'workspaces', app.account_plan(v_uid),
    'due_at', (select a.due_at from app.account_deletions a where a.user_id = v_uid),
    'recent_sign_in', app.recent_sign_in()
  );
end
$$;

create function public.account_deletion_status() returns timestamptz
  language sql stable security definer set search_path = ''
as $$ select a.due_at from app.account_deletions a where a.user_id = auth.uid() $$;

-- Schedules the account deletion. confirm must be "delete my account".
create function public.request_account_deletion(confirm text) returns timestamptz
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_plan jsonb;
  v_due timestamptz := now() + app.deletion_grace();
  v_ids uuid[] := '{}';
  r jsonb;
begin
  if v_uid is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  if lower(app.squish(confirm)) <> 'delete my account' then
    raise exception 'Type "delete my account" to confirm.' using errcode = '22023';
  end if;
  if exists (select 1 from app.account_deletions a where a.user_id = v_uid) then
    raise exception 'Your account is already scheduled for deletion.' using errcode = 'P0001';
  end if;
  perform app.require_recent_sign_in();
  v_plan := app.account_plan(v_uid);
  if exists (select 1 from jsonb_array_elements(v_plan) e where e ->> 'action' = 'blocked') then
    raise exception 'Make someone else an owner first, or delete the workspace, in each workspace where you are the only owner.'
      using errcode = 'P0001';
  end if;

  perform set_config('app.deletion_op', 'on', true);
  for r in select e from jsonb_array_elements(v_plan) e where e ->> 'action' = 'delete_workspace' loop
    update public.workspaces w
       set deletion_requested_at = now(), deletion_requested_by = (r ->> 'member_id')::uuid, deletion_due_at = v_due
     where w.id = (r ->> 'workspace_id')::uuid and w.deletion_requested_at is null;
    if found then
      v_ids := v_ids || (r ->> 'workspace_id')::uuid;
    end if;
  end loop;
  perform set_config('app.deletion_op', '', true);

  insert into app.account_deletions (user_id, requested_at, due_at, workspace_ids)
  values (v_uid, now(), v_due, v_ids);
  return v_due;
end
$$;

create function public.cancel_account_deletion() returns void
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_ids uuid[];
begin
  if v_uid is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  delete from app.account_deletions a where a.user_id = v_uid returning a.workspace_ids into v_ids;
  if not found then
    raise exception 'Your account is not scheduled for deletion.' using errcode = 'P0001';
  end if;
  perform set_config('app.deletion_op', 'on', true);
  update public.workspaces w
     set deletion_requested_at = null, deletion_requested_by = null, deletion_due_at = null
   where w.id = any (v_ids);
  perform set_config('app.deletion_op', '', true);
end
$$;

-- "Delete now" for the account: confirm must be "delete my account" again.
create function public.check_account_delete_now(confirm text) returns boolean
  language plpgsql stable security definer set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  if not exists (select 1 from app.account_deletions a where a.user_id = auth.uid()) then
    raise exception 'Schedule the deletion first.' using errcode = 'P0001';
  end if;
  if lower(app.squish(confirm)) <> 'delete my account' then
    raise exception 'Type "delete my account" to confirm.' using errcode = '22023';
  end if;
  perform app.require_recent_sign_in();
  return true;
end
$$;

-- For the daily job (secret key only).
create function public.due_account_deletions() returns table (user_id uuid)
  language sql stable security definer set search_path = ''
as $$ select a.user_id from app.account_deletions a where a.due_at <= now() order by a.due_at $$;

-- For the server before an account deletion (secret key only): the workspaces it deletes, and
-- every member row of the person (for calendar token revocation).
create function public.account_deletion_targets(p_user uuid) returns jsonb
  language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'workspace_ids', coalesce((
      select to_jsonb(a.workspace_ids) from app.account_deletions a where a.user_id = p_user
    ), '[]'::jsonb),
    'member_ids', coalesce((
      select jsonb_agg(m.id) from public.members m
       where m.user_id = p_user
          or (m.user_id is null and m.removed_at is null
              and lower(m.email::text) = (
                select lower(u.email) from auth.users u where u.id = p_user and u.email_confirmed_at is not null))
    ), '[]'::jsonb)
  )
$$;

-- Carries out the account deletion in the database (secret key only): deletes the scheduled
-- workspaces, removes the person from every other workspace with their entries kept, including
-- invitations to their confirmed address, removes that address from the installation lists, logs it.
-- Server code then deletes the auth user. Refused while they are the only owner of a workspace
-- with other active people (they changed that after scheduling); the job reports it.
create function public.execute_account_deletion(p_user uuid) returns jsonb
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_email text;
  v_ids uuid[];
  v_requested timestamptz;
  v_deleted integer := 0;
  v_removed integer := 0;
  r record;
begin
  -- The address counts only when it is confirmed; otherwise only rows linked to the account match.
  select lower(u.email) into v_email from auth.users u where u.id = p_user and u.email_confirmed_at is not null;
  select a.workspace_ids, a.requested_at into v_ids, v_requested from app.account_deletions a where a.user_id = p_user;
  v_ids := coalesce(v_ids, '{}');

  for r in select unnest(v_ids) as id loop
    if app.execute_workspace_deletion(r.id) is not null then
      v_deleted := v_deleted + 1;
    end if;
  end loop;

  for r in
    select m.id, m.workspace_id, m.role, m.archived_at, m.user_id from public.members m
     where m.removed_at is null
       and (m.user_id = p_user or (m.user_id is null and v_email is not null and lower(m.email::text) = v_email))
  loop
    if r.role = 'owner' and r.archived_at is null and r.user_id is not null and not exists (
      select 1 from public.members o
       where o.workspace_id = r.workspace_id and o.id <> r.id and o.role = 'owner'
         and o.archived_at is null and o.user_id is not null
    ) then
      raise exception 'The person is the only owner of a workspace with other people. Make someone else an owner first.'
        using errcode = 'P0001';
    end if;
    perform app.remove_member_core(r.workspace_id, r.id, 'keep');
    v_removed := v_removed + 1;
  end loop;

  if v_email is not null then
    delete from app.workspace_creators c where lower(c.email::text) = v_email;
    delete from app.install_admins c where lower(c.email::text) = v_email;
  end if;

  insert into app.deletion_log (kind, counts, requested_at)
  values ('account', jsonb_build_object('workspaces_deleted', v_deleted, 'memberships_removed', v_removed),
          coalesce(v_requested, now()));
  delete from app.account_deletions a where a.user_id = p_user;
  return jsonb_build_object('workspaces_deleted', v_deleted, 'memberships_removed', v_removed);
end
$$;

----------------------------------------------------------------------------------------------
-- Installation administrators
----------------------------------------------------------------------------------------------

create function app.is_install_admin() returns boolean
  language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
      from auth.users u
      join app.install_admins a on lower(a.email::text) = lower(u.email::text)
     where u.id = auth.uid() and u.email_confirmed_at is not null
  )
$$;

create function app.require_install_admin() returns void
  language plpgsql stable security definer set search_path = ''
as $$
begin
  if auth.uid() is null or not app.is_install_admin() then
    raise exception 'Only an installation administrator can do this.' using errcode = '42501';
  end if;
end
$$;

create function public.is_install_admin() returns boolean
  language sql stable security definer set search_path = ''
as $$ select auth.uid() is not null and app.is_install_admin() $$;

-- Secret key only: makes app.install_admins equal to the list (from INSTALL_ADMIN_EMAILS).
create function public.sync_install_admins(emails text[]) returns integer
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_list text[] := array(
    select distinct lower(btrim(e)) from unnest(coalesce(emails, '{}')) e
     where btrim(e) ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'
  );
begin
  delete from app.install_admins a where not (lower(a.email::text) = any (v_list));
  insert into app.install_admins (email) select unnest(v_list) on conflict do nothing;
  return cardinality(v_list);
end
$$;

create function public.install_overview() returns jsonb
  language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_install_admin();
  return jsonb_build_object(
    'mode', coalesce((select s.workspace_creation from app.install_settings s where s.id), 'open'),
    'creators', coalesce((
      select jsonb_agg(jsonb_build_object('email', c.email, 'added_at', c.added_at) order by c.email)
        from app.workspace_creators c
    ), '[]'::jsonb)
  );
end
$$;

create function public.install_set_creation_mode(mode text) returns void
  language plpgsql volatile security definer set search_path = ''
as $$
begin
  perform app.require_install_admin();
  if mode is null or mode not in ('open', 'invite') then
    raise exception 'Choose open or by invitation.' using errcode = '22023';
  end if;
  insert into app.install_settings (id, workspace_creation) values (true, mode)
  on conflict (id) do update set workspace_creation = excluded.workspace_creation;
end
$$;

create function public.install_add_creator(email text) returns void
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v text := lower(btrim(coalesce(install_add_creator.email, '')));
begin
  perform app.require_install_admin();
  if v !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' or length(v) > 254 then
    raise exception 'Enter an email address, like name@example.com.' using errcode = '22023';
  end if;
  insert into app.workspace_creators (email) values (v) on conflict do nothing;
end
$$;

create function public.install_remove_creator(email text) returns void
  language plpgsql volatile security definer set search_path = ''
as $$
begin
  perform app.require_install_admin();
  delete from app.workspace_creators c where lower(c.email::text) = lower(btrim(coalesce(install_remove_creator.email, '')));
end
$$;

-- Every workspace with counts and deletion status. No client, project or money data.
create function public.install_workspaces()
  returns table (id uuid, name text, created_at timestamptz, people bigint, entries bigint, deletion_due_at timestamptz)
  language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_install_admin();
  return query
    select w.id, w.name, w.created_at,
           (select count(*) from public.members m where m.workspace_id = w.id and m.archived_at is null),
           (select count(*) from public.time_entries e where e.workspace_id = w.id),
           w.deletion_due_at
      from public.workspaces w
     order by w.name;
end
$$;

-- Creates a workspace with the standard task groups and tasks, and an invited owner (no login
-- link; it links when that person signs in). The caller does not become a member.
create function public.install_create_workspace(name text, slug text, owner_email text, owner_name text) returns uuid
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_ws uuid;
  v_email text := lower(btrim(coalesce(owner_email, '')));
  v_name text := app.squish(owner_name);
begin
  perform app.require_install_admin();
  if v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' or length(v_email) > 254 then
    raise exception 'Enter the owner''s email address, like name@example.com.' using errcode = '22023';
  end if;
  if v_name = '' or length(v_name) > 120 then
    raise exception 'Enter the owner''s name, up to 120 characters.' using errcode = '22023';
  end if;
  -- app.create_workspace makes the caller the owner; the row is then handed to the invited owner.
  v_ws := app.create_workspace(name, slug);
  update public.members m
     set email = v_email, name = v_name, user_id = null, avatar_url = null
   where m.workspace_id = v_ws and m.user_id = auth.uid();
  return v_ws;
end
$$;

----------------------------------------------------------------------------------------------
-- Grants. Supabase grants execute on new public functions to anon and authenticated by default,
-- so each function is revoked from them first.
----------------------------------------------------------------------------------------------

revoke execute on function
  app.deletion_grace(), app.salted_hash(text), app.workspace_is_pending(uuid), app.recent_sign_in(),
  app.require_recent_sign_in(), app.squish(text), app.workspace_counts(uuid),
  app.execute_workspace_deletion(uuid), app.require_owner(uuid), app.remove_member_core(uuid, uuid, text),
  app.account_plan(uuid), app.is_install_admin(), app.require_install_admin()
from public;

revoke execute on function
  public.workspace_deletion_summary(uuid), public.request_workspace_deletion(uuid, text),
  public.cancel_workspace_deletion(uuid), public.check_workspace_delete_now(uuid, text),
  public.due_workspace_deletions(), public.execute_workspace_deletion(uuid), public.workspace_calendar_members(uuid),
  public.member_removal_summary(uuid, uuid), public.remove_member(uuid, uuid, text, text),
  public.member_has_calendar(uuid, uuid),
  public.account_deletion_plan(), public.account_deletion_status(), public.request_account_deletion(text),
  public.cancel_account_deletion(), public.check_account_delete_now(text), public.due_account_deletions(),
  public.account_deletion_targets(uuid), public.execute_account_deletion(uuid),
  public.is_install_admin(), public.sync_install_admins(text[]), public.install_overview(),
  public.install_set_creation_mode(text), public.install_add_creator(text), public.install_remove_creator(text),
  public.install_workspaces(), public.install_create_workspace(text, text, text, text)
from public, anon, authenticated;

-- Signed-in people. Each function checks the caller itself.
grant execute on function
  public.workspace_deletion_summary(uuid), public.request_workspace_deletion(uuid, text),
  public.cancel_workspace_deletion(uuid), public.check_workspace_delete_now(uuid, text),
  public.member_removal_summary(uuid, uuid), public.remove_member(uuid, uuid, text, text),
  public.account_deletion_plan(), public.account_deletion_status(), public.request_account_deletion(text),
  public.cancel_account_deletion(), public.check_account_delete_now(text),
  public.is_install_admin(), public.install_overview(), public.install_set_creation_mode(text),
  public.install_add_creator(text), public.install_remove_creator(text), public.install_workspaces(),
  public.install_create_workspace(text, text, text, text)
to authenticated;

-- Server code with the secret key.
grant execute on function
  public.due_workspace_deletions(), public.execute_workspace_deletion(uuid), public.workspace_calendar_members(uuid),
  public.member_has_calendar(uuid, uuid), public.due_account_deletions(), public.account_deletion_targets(uuid),
  public.execute_account_deletion(uuid), public.sync_install_admins(text[])
to service_role;

-- recent_sign_in runs inside the functions above as their owner; the claim wrapper calls
-- app.claim_memberships as the caller.
grant execute on function app.claim_memberships() to authenticated;
