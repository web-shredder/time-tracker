-- Security fixes: domain auto-join, login links on member rows, and manager self-promotion.

----------------------------------------------------------------------------------------------
-- 1. Domain auto-join.
-- A domain belongs to at most one workspace. An owner or admin adds only the domain of their
-- own confirmed email, through add_workspace_domain, and never a public mail domain.
-- claim_memberships (0004) adds 'member' rows only; it is replaced below for finding 2.
----------------------------------------------------------------------------------------------

create unique index workspace_domains_domain_key on public.workspace_domains (lower(domain));

drop policy workspace_domains_insert on public.workspace_domains;
drop policy workspace_domains_update on public.workspace_domains;
drop policy workspace_domains_delete on public.workspace_domains;
revoke insert, update, delete on public.workspace_domains from authenticated;

-- Adds the domain of the caller's confirmed email to ws. Returns the domain.
create function public.add_workspace_domain(ws uuid) returns text
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_domain text;
begin
  if v_uid is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;

  if app.role_in(ws) is distinct from 'owner' and app.role_in(ws) is distinct from 'admin' then
    raise exception 'Only an owner or admin can change the workspace''s domains.'
      using errcode = '42501';
  end if;

  select u.email into v_email
  from auth.users u
  where u.id = v_uid and u.email_confirmed_at is not null and u.email is not null;

  if v_email is null then
    raise exception 'Your email address is not confirmed.' using errcode = '42501';
  end if;

  v_domain := lower(substring(v_email from '@([^@]+)$'));
  if v_domain is null or v_domain = '' then
    raise exception 'Your email address has no domain.' using errcode = '22023';
  end if;

  if v_domain = any (array[
    'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
    'yahoo.com', 'ymail.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me',
    'protonmail.com', 'pm.me', 'gmx.com', 'gmx.net', 'mail.com', 'zoho.com', 'yandex.com',
    'hey.com', 'fastmail.com', 'duck.com', 'outlook.co.uk', 'hotmail.co.uk', 'yahoo.co.uk',
    'aim.com', 'zohomail.com', 'tutanota.com', 'tuta.io', 'mail.ru', 'qq.com', '163.com'
  ]) then
    raise exception 'Public email domains cannot be used for automatic joining.'
      using errcode = '22023';
  end if;

  if exists (
    select 1 from public.workspace_domains d
    where lower(d.domain) = v_domain and d.workspace_id = ws
  ) then
    return v_domain;
  end if;

  if exists (select 1 from public.workspace_domains d where lower(d.domain) = v_domain) then
    raise exception 'Another workspace already uses this domain.' using errcode = '23505';
  end if;

  begin
    insert into public.workspace_domains (workspace_id, domain) values (ws, v_domain);
  exception when unique_violation then
    raise exception 'Another workspace already uses this domain.' using errcode = '23505';
  end;

  return v_domain;
end
$$;

-- Removes a domain from ws. Returns true when a row was removed.
create function public.remove_workspace_domain(ws uuid, domain text) returns boolean
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_removed integer;
begin
  if auth.uid() is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;

  if app.role_in(ws) is distinct from 'owner' and app.role_in(ws) is distinct from 'admin' then
    raise exception 'Only an owner or admin can change the workspace''s domains.'
      using errcode = '42501';
  end if;

  delete from public.workspace_domains d
   where d.workspace_id = ws
     and lower(d.domain) = lower(btrim(coalesce(remove_workspace_domain.domain, '')));
  get diagnostics v_removed = row_count;
  return v_removed > 0;
end
$$;

revoke execute on function
  public.add_workspace_domain(uuid), public.remove_workspace_domain(uuid, text)
from public, anon;
grant execute on function
  public.add_workspace_domain(uuid), public.remove_workspace_domain(uuid, text)
to authenticated;

----------------------------------------------------------------------------------------------
-- 2. Login links on member rows.
-- One member row per (workspace, user). Only security definer code (claim_memberships,
-- create_workspace) and the service role set members.user_id; authenticated statements cannot.
-- The trigger function is security invoker on purpose: current_user is then the caller's role,
-- while inside a security definer function it is that function's owner.
----------------------------------------------------------------------------------------------

create unique index members_workspace_user_key
  on public.members (workspace_id, user_id) where user_id is not null;

create function app.guard_member_user_id() returns trigger
  language plpgsql security invoker set search_path = ''
as $$
begin
  if current_user = 'authenticated' then
    if tg_op = 'INSERT' and new.user_id is not null then
      raise exception 'A member row is linked to an account only by sign-in.'
        using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' and new.user_id is distinct from old.user_id then
      raise exception 'A member row is linked to an account only by sign-in.'
        using errcode = '42501';
    end if;
  end if;
  return new;
end
$$;

revoke execute on function app.guard_member_user_id() from public;

create trigger members_guard_user_id
  before insert or update on public.members
  for each row execute function app.guard_member_user_id();

-- Same as 0004, except step 1 skips a workspace where the caller already has a member row,
-- so the unique index above cannot make sign-in fail.
create or replace function app.claim_memberships() returns integer
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_name text;
  v_domain text;
  v_linked integer;
  v_added integer;
begin
  if v_uid is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;

  select u.email,
         coalesce(nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''), split_part(u.email, '@', 1))
    into v_email, v_name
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
        and (lower(m.email::text) = lower(v_email) or m.user_id = v_uid)
   )
  on conflict do nothing;
  get diagnostics v_added = row_count;

  return v_linked + v_added;
end
$$;

----------------------------------------------------------------------------------------------
-- 3. Manager self-promotion.
-- Owner and admin write any project's rows. A manager writes only projects they manage
-- (app.manages_project), and never a project_members row with is_manager = true. A manager who
-- creates a project becomes its manager through a trigger.
----------------------------------------------------------------------------------------------

-- True when the caller is an owner or admin of ws, or a manager who manages the project.
create function app.can_edit_project(ws uuid, project uuid) returns boolean
  language sql stable security definer set search_path = ''
as $$
  select coalesce(app.role_in(ws) in ('owner', 'admin'), false)
      or (app.role_in(ws) = 'manager' and app.manages_project(project))
$$;

revoke execute on function app.can_edit_project(uuid, uuid) from public;
grant execute on function app.can_edit_project(uuid, uuid) to authenticated, service_role;

-- projects: insert unchanged (owner, admin, manager); update and delete need can_edit_project.
drop policy projects_update on public.projects;
drop policy projects_delete on public.projects;
create policy projects_update on public.projects for update to authenticated
  using (app.can_edit_project(workspace_id, id))
  with check (app.can_edit_project(workspace_id, id));
create policy projects_delete on public.projects for delete to authenticated
  using (app.can_edit_project(workspace_id, id));

-- project_members: a manager writes only is_manager = false rows on projects they manage.
drop policy project_members_insert on public.project_members;
drop policy project_members_update on public.project_members;
drop policy project_members_delete on public.project_members;
create policy project_members_insert on public.project_members for insert to authenticated
  with check (
    app.role_in(workspace_id) in ('owner', 'admin')
    or (not is_manager and app.can_edit_project(workspace_id, project_id))
  );
create policy project_members_update on public.project_members for update to authenticated
  using (
    app.role_in(workspace_id) in ('owner', 'admin')
    or (not is_manager and app.can_edit_project(workspace_id, project_id))
  )
  with check (
    app.role_in(workspace_id) in ('owner', 'admin')
    or (not is_manager and app.can_edit_project(workspace_id, project_id))
  );
create policy project_members_delete on public.project_members for delete to authenticated
  using (
    app.role_in(workspace_id) in ('owner', 'admin')
    or (not is_manager and app.can_edit_project(workspace_id, project_id))
  );

-- project_tasks: every member reads; writes need can_edit_project.
drop policy project_tasks_insert on public.project_tasks;
drop policy project_tasks_update on public.project_tasks;
drop policy project_tasks_delete on public.project_tasks;
create policy project_tasks_insert on public.project_tasks for insert to authenticated
  with check (app.can_edit_project(workspace_id, project_id));
create policy project_tasks_update on public.project_tasks for update to authenticated
  using (app.can_edit_project(workspace_id, project_id))
  with check (app.can_edit_project(workspace_id, project_id));
create policy project_tasks_delete on public.project_tasks for delete to authenticated
  using (app.can_edit_project(workspace_id, project_id));

-- Rates and fees: owner, admin or manager reads (as before); writes need can_edit_project.
do $$
declare
  t text;
begin
  foreach t in array array['project_rates', 'project_member_rates', 'retainer_terms'] loop
    execute format('drop policy %1$s_all on public.%1$I', t);
    execute format('create policy %1$s_select on public.%1$I for select to authenticated
      using (app.role_in(workspace_id) in (''owner'', ''admin'', ''manager''))', t);
    execute format('create policy %1$s_insert on public.%1$I for insert to authenticated
      with check (app.can_edit_project(workspace_id, project_id))', t);
    execute format('create policy %1$s_update on public.%1$I for update to authenticated
      using (app.can_edit_project(workspace_id, project_id))
      with check (app.can_edit_project(workspace_id, project_id))', t);
    execute format('create policy %1$s_delete on public.%1$I for delete to authenticated
      using (app.can_edit_project(workspace_id, project_id))', t);
  end loop;
end
$$;

-- after insert on projects: a manager who creates a project becomes its manager.
create function app.add_creating_manager() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  v_member uuid;
begin
  select m.id into v_member
  from public.members m
  where m.workspace_id = new.workspace_id and m.user_id = auth.uid()
    and m.archived_at is null and m.role = 'manager';

  if v_member is not null then
    insert into public.project_members (project_id, member_id, workspace_id, is_manager)
    values (new.id, v_member, new.workspace_id, true)
    on conflict (project_id, member_id) do update set is_manager = true;
  end if;
  return null;
end
$$;

revoke execute on function app.add_creating_manager() from public;

create trigger projects_add_creating_manager
  after insert on public.projects
  for each row execute function app.add_creating_manager();
