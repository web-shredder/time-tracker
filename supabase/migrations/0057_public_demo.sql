-- A public, read-only demo: a workspace of invented data that anyone can open at /demo without an
-- account (docs/setup/DEMO.md).
--
-- 1. workspaces.public_demo: off everywhere by default, at most one workspace at a time, changed
--    only by an installation administrator through public.install_set_public_demo. That function
--    refuses a workspace where anyone who can sign in has a real address: every member linked to a
--    sign-in must have an address at a reserved example domain (RFC 2606), so a real agency's
--    workspace cannot be made public by mistake.
-- 2. The demo identity is the sign-in linked to the demo workspace's owner member. The server keeps
--    its session and reads the demo with it under row-level security as an owner (so cost and margin
--    show, from invented rates); visitors never receive it.
-- 3. Read-only in the database. app.block_pending_deletion (0040), which is on every workspace table,
--    now first refuses (a) every insert, update and delete made with the demo identity's session, in
--    any workspace, also inside security definer functions and before the deletion functions'
--    bypass, and (b) every write made with any person's session to a public demo workspace. The
--    tables that have no workspace_id and that a person's session writes (member_prefs,
--    member_table_prefs, app.account_deletions) get the same check for the demo identity. Server
--    jobs with the secret key (the demo seed) are not refused by these.
-- 4. Spending. Assistant usage, invitation and reminder emails, API tokens, Google Calendar and Asana
--    connections and invoice messages cannot be added to a public demo workspace by anyone, the
--    secret key included, and a notice recipient there is never emailed (email_status 'skipped').

alter table public.workspaces add column public_demo boolean not null default false;

create unique index workspaces_one_public_demo on public.workspaces (public_demo) where public_demo;

----------------------------------------------------------------------------------------------
-- Helpers
----------------------------------------------------------------------------------------------

create function app.is_public_demo(ws uuid) returns boolean
  language sql stable security definer set search_path = ''
as $$
  select coalesce((select w.public_demo from public.workspaces w where w.id = ws), false)
$$;

-- True when the caller's session belongs to a member of a public demo workspace.
create function app.is_demo_identity() returns boolean
  language sql stable security definer set search_path = ''
as $$
  select auth.uid() is not null and exists (
    select 1
      from public.members m
      join public.workspaces w on w.id = m.workspace_id
     where m.user_id = auth.uid() and w.public_demo
  )
$$;

-- True inside public.install_set_public_demo only.
create function app.demo_op() returns boolean
  language sql stable set search_path = ''
as $$ select coalesce(current_setting('app.demo_op', true), '') = 'on' $$;

create function app.refuse_demo_write() returns void
  language plpgsql stable set search_path = ''
as $$
begin
  raise exception 'The demo is read-only.' using errcode = 'P0001', hint = 'public_demo';
end
$$;

----------------------------------------------------------------------------------------------
-- Read-only: the deletion trigger on every workspace table, with the demo checks first
----------------------------------------------------------------------------------------------

create or replace function app.block_pending_deletion() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  v_ws uuid;
begin
  if tg_table_name = 'workspaces' then
    v_ws := case when tg_op = 'DELETE' then old.id else new.id end;
  elsif tg_op = 'DELETE' then
    v_ws := (to_jsonb(old) ->> 'workspace_id')::uuid;
  else
    v_ws := (to_jsonb(new) ->> 'workspace_id')::uuid;
  end if;

  -- The public demo (0057): checked before the deletion functions' bypass below, so no function
  -- that sets app.deletion_op (claim_memberships, the deletion requests) writes for the demo.
  if auth.uid() is not null and not app.demo_op() then
    if app.is_demo_identity() then
      perform app.refuse_demo_write();
    end if;
    -- An update that moves a row out of a demo workspace is refused by 0008; checking the old
    -- row's workspace as well covers a delete and an update alike.
    if app.is_public_demo(v_ws)
       or (tg_op = 'UPDATE' and tg_table_name <> 'workspaces' and app.is_public_demo((to_jsonb(old) ->> 'workspace_id')::uuid)) then
      perform app.refuse_demo_write();
    end if;
  end if;

  if coalesce(current_setting('app.deletion_op', true), '') = 'on' or auth.uid() is null then
    if tg_op = 'DELETE' then return old; end if;
    return new;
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

-- Tables without workspace_id that a person's own session writes: the demo identity's writes there
-- are refused too.
create function app.block_demo_identity() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is not null and not app.demo_op() and app.is_demo_identity() then
    perform app.refuse_demo_write();
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end
$$;

revoke execute on function app.block_demo_identity() from public;

create trigger block_demo_identity before insert or update or delete on public.member_prefs
  for each row execute function app.block_demo_identity();
create trigger block_demo_identity before insert or update or delete on public.member_table_prefs
  for each row execute function app.block_demo_identity();
create trigger block_demo_identity before insert or update or delete on app.account_deletions
  for each row execute function app.block_demo_identity();

----------------------------------------------------------------------------------------------
-- Spending: refused in a public demo workspace for every caller, the secret key included
----------------------------------------------------------------------------------------------

create function app.block_demo_spend() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if not app.demo_op() and app.is_public_demo((to_jsonb(new) ->> 'workspace_id')::uuid) then
    perform app.refuse_demo_write();
  end if;
  return new;
end
$$;

revoke execute on function app.block_demo_spend() from public;

do $$
declare
  t text;
begin
  foreach t in array array[
    'assistant_usage', 'invitation_sends', 'reminder_sends', 'api_tokens',
    'calendar_connections', 'asana_connections', 'document_messages'
  ]
  loop
    if to_regclass('public.' || t) is not null then
      execute format('drop trigger if exists block_demo_spend on public.%I', t);
      execute format(
        'create trigger block_demo_spend before insert on public.%I
           for each row execute function app.block_demo_spend()', t);
    end if;
  end loop;
end;
$$;

-- A notice in a public demo workspace is shown in the app and never emailed.
create function app.demo_notice_no_email() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if app.is_public_demo(new.workspace_id) then
    new.email_status := 'skipped';
  end if;
  return new;
end
$$;

revoke execute on function app.demo_notice_no_email() from public;

create trigger demo_notice_no_email before insert or update on public.notice_reads
  for each row execute function app.demo_notice_no_email();

----------------------------------------------------------------------------------------------
-- The flag: only through public.install_set_public_demo
----------------------------------------------------------------------------------------------

create function app.guard_public_demo() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if app.demo_op() then
    return new;
  end if;
  if (tg_op = 'INSERT' and new.public_demo) or (tg_op = 'UPDATE' and new.public_demo is distinct from old.public_demo) then
    raise exception 'Only an installation administrator can turn the public demo on or off.' using errcode = '42501';
  end if;
  return new;
end
$$;

revoke execute on function app.guard_public_demo() from public;

create trigger guard_public_demo before insert or update on public.workspaces
  for each row execute function app.guard_public_demo();

-- Turns the public demo on for one workspace (and off for any other), or off. On: the workspace
-- must exist, must not be scheduled for deletion, must have an active owner linked to a sign-in
-- (the demo identity), and every member linked to a sign-in must have an address at a reserved
-- example domain. Its API tokens are revoked.
create function public.install_set_public_demo(ws uuid, enabled boolean) returns void
  language plpgsql volatile security definer set search_path = ''
as $$
begin
  perform app.require_install_admin();
  perform set_config('app.demo_op', 'on', true);
  if not coalesce(enabled, false) then
    update public.workspaces w set public_demo = false where w.id = ws and w.public_demo;
    perform set_config('app.demo_op', '', true);
    return;
  end if;

  if not exists (select 1 from public.workspaces w where w.id = ws) then
    raise exception 'That workspace does not exist.' using errcode = '22023';
  end if;
  if app.workspace_is_pending(ws) then
    raise exception 'That workspace is scheduled for deletion.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.members m
     where m.workspace_id = ws and m.role = 'owner' and m.archived_at is null and m.user_id is not null
  ) then
    raise exception 'The demo needs an owner linked to a sign-in. Run pnpm seed-dev --demo first.' using errcode = '22023';
  end if;
  if exists (
    select 1
      from public.members m
      join auth.users u on u.id = m.user_id
     where m.workspace_id = ws
       and not (lower(coalesce(u.email, '')) ~ '(\.example|[@.]example\.(com|net|org))$')
  ) then
    raise exception 'Only a workspace of sample data can be the public demo: every person in it who can sign in must have an address at an example domain.'
      using errcode = '22023';
  end if;

  update public.api_tokens t set revoked_at = now() where t.workspace_id = ws and t.revoked_at is null;
  update public.workspaces w set public_demo = false where w.public_demo and w.id <> ws;
  update public.workspaces w set public_demo = true where w.id = ws;
  perform set_config('app.demo_op', '', true);
end
$$;

-- The workspace that is the public demo, for the Installation page.
create function public.install_public_demo() returns uuid
  language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_install_admin();
  return (select w.id from public.workspaces w where w.public_demo limit 1);
end
$$;

-- The public demo's slug, or null. Anyone may ask: /demo and the links to it.
create function public.public_demo_slug() returns text
  language sql stable security definer set search_path = ''
as $$ select w.slug from public.workspaces w where w.public_demo limit 1 $$;

-- The public demo's workspace and the sign-in the server uses to read it (its first active owner
-- linked to a sign-in). Server code with the secret key only.
create function public.public_demo_identity()
  returns table (workspace_id uuid, slug text, name text, user_id uuid, email text)
  language sql stable security definer set search_path = ''
as $$
  select w.id, w.slug, w.name, m.user_id, u.email
    from public.workspaces w
    join public.members m on m.workspace_id = w.id and m.role = 'owner' and m.archived_at is null and m.user_id is not null
    join auth.users u on u.id = m.user_id
   where w.public_demo
   order by m.created_at, m.id
   limit 1
$$;

revoke execute on function
  app.is_public_demo(uuid), app.is_demo_identity(), app.demo_op(), app.refuse_demo_write()
from public;

revoke execute on function
  public.install_set_public_demo(uuid, boolean), public.install_public_demo(),
  public.public_demo_slug(), public.public_demo_identity()
from public, anon, authenticated;

grant execute on function public.install_set_public_demo(uuid, boolean), public.install_public_demo() to authenticated;
grant execute on function public.public_demo_slug() to anon, authenticated;
grant execute on function public.public_demo_identity() to service_role;
