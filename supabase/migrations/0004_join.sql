-- Joining workspaces: linking invited members on sign-in and creating a new workspace.
-- Both functions run as security definer, because an authenticated person cannot insert into
-- workspaces or into members of a workspace they do not belong to yet. Each one acts only for
-- auth.uid() and reads the email from auth.users, never from an argument.
-- PostgREST exposes only the public schema, so public.claim_memberships() and
-- public.create_workspace(name, slug) are thin wrappers that the app calls with rpc().

-- For the caller's confirmed email:
--   1. links members rows with that email (case-insensitive) and no user_id, unless archived;
--   2. adds a 'member' row in each workspace whose workspace_domains.domain equals the email's
--      domain, when that workspace has no row for this email or this user (archived rows count,
--      so an archived person does not come back by signing in again).
-- Returns the number of rows linked or added. Running it again changes nothing.
create function app.claim_memberships() returns integer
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
     and m.archived_at is null;
  get diagnostics v_linked = row_count;

  insert into public.members (workspace_id, user_id, email, name, role)
  select d.workspace_id, v_uid, lower(v_email), v_name, 'member'
    from (select distinct wd.workspace_id from public.workspace_domains wd
           where lower(wd.domain) = v_domain) d
   where not exists (
     select 1 from public.members m
      where m.workspace_id = d.workspace_id
        and (lower(m.email::text) = lower(v_email) or m.user_id = v_uid)
   )
  on conflict (workspace_id, email) do nothing;
  get diagnostics v_added = row_count;

  return v_linked + v_added;
end
$$;

-- Creates a workspace with the caller as owner and the eight default tasks. Returns its id.
create function app.create_workspace(name text, slug text) returns uuid
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_name text := btrim(coalesce(create_workspace.name, ''));
  v_slug text := coalesce(create_workspace.slug, '');
  v_email text;
  v_person text;
  v_ws uuid;
begin
  if v_uid is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;

  if v_name = '' then
    raise exception 'Enter a workspace name.' using errcode = '22023';
  end if;

  if v_slug !~ '^[a-z0-9-]{3,40}$' then
    raise exception 'The slug must be 3 to 40 lowercase letters, digits or hyphens.'
      using errcode = '22023';
  end if;

  if v_slug in ('w', 'api', 'auth', 'sign-in', 'start', 'dev', 'settings', 'admin') then
    raise exception 'The slug "%" is reserved. Choose another.', v_slug using errcode = '22023';
  end if;

  if exists (select 1 from public.workspaces w where w.slug = v_slug) then
    raise exception 'The slug "%" is already taken. Choose another.', v_slug using errcode = '23505';
  end if;

  select u.email,
         coalesce(nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''), split_part(u.email, '@', 1))
    into v_email, v_person
  from auth.users u
  where u.id = v_uid;

  if v_email is null then
    raise exception 'Your account has no email address.' using errcode = '42501';
  end if;

  begin
    insert into public.workspaces (name, slug) values (v_name, v_slug) returning id into v_ws;
  exception when unique_violation then
    raise exception 'The slug "%" is already taken. Choose another.', v_slug using errcode = '23505';
  end;

  insert into public.members (workspace_id, user_id, email, name, role)
  values (v_ws, v_uid, lower(v_email), v_person, 'owner');

  insert into public.tasks (workspace_id, name, billable_default, add_to_new_projects)
  select v_ws, t.name, true, true
    from unnest(array[
      'Admin', 'Communicate', 'Meet', 'Project Manage',
      'Reporting', 'SEO / Content', 'Strategy', 'Web Dev'
    ]) as t(name);

  return v_ws;
end
$$;

create function public.claim_memberships() returns integer
  language sql volatile security invoker set search_path = ''
as $$ select app.claim_memberships() $$;

create function public.create_workspace(name text, slug text) returns uuid
  language sql volatile security invoker set search_path = ''
as $$ select app.create_workspace(name, slug) $$;

revoke execute on function
  app.claim_memberships(), app.create_workspace(text, text),
  public.claim_memberships(), public.create_workspace(text, text)
from public, anon;

grant execute on function
  app.claim_memberships(), app.create_workspace(text, text),
  public.claim_memberships(), public.create_workspace(text, text)
to authenticated;
