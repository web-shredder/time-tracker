-- Logos and profile photos.
--
-- clients.website_domain: the client's website host, lowercase, no scheme or path.
-- clients and workspaces get a logo: an object in the public Storage bucket "logos" at
-- <workspace_id>/<random uuid>.<ext>. Only server code writes objects, with the service key, so
-- the bucket has no policies for authenticated. The logo columns follow the tables' existing
-- policies (clients: owner, admin, manager; workspaces: owner, admin), and the check constraints
-- keep a logo path inside the row's own workspace folder.
-- members.avatar_url: the person's Google profile photo, set by claim_memberships at sign-in.
-- members keeps its policies from 0002: owner and admin are the only direct writers.

alter table public.clients
  add column website_domain text,
  add column logo_path text,
  add column logo_source text,
  add column logo_updated_at timestamptz,
  add constraint clients_website_domain_check check (
    website_domain is null or (
      length(website_domain) <= 253
      and website_domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$'
    )
  ),
  add constraint clients_logo_source_check check (logo_source in ('fetched', 'uploaded')),
  add constraint clients_logo_pair_check check ((logo_path is null) = (logo_source is null)),
  add constraint clients_logo_path_check check (
    logo_path is null
    or logo_path ~ ('^' || workspace_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp|gif|ico|svg)$')
  );

alter table public.workspaces
  add column logo_path text,
  add column logo_source text,
  add column logo_updated_at timestamptz,
  add constraint workspaces_logo_source_check check (logo_source in ('fetched', 'uploaded')),
  add constraint workspaces_logo_pair_check check ((logo_path is null) = (logo_source is null)),
  add constraint workspaces_logo_path_check check (
    logo_path is null
    or logo_path ~ ('^' || id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp|gif|ico|svg)$')
  );

alter table public.members
  add column avatar_url text,
  add constraint members_avatar_url_check check (
    avatar_url is null or (length(avatar_url) <= 2048 and avatar_url ~ '^https://[^[:space:]"''<>\\]+$')
  );

-- Same as 0005, plus: for every member row of the caller, sets avatar_url from the account's
-- avatar_url (else picture) when that value is an https URL, and sets name from full_name when
-- the row's name is empty.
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
        and (lower(m.email::text) = lower(v_email) or m.user_id = v_uid)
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

-- Storage bucket for logos: public read, 1 MB per object, image types only. PGlite (tests) has
-- no storage schema, so the insert runs only where storage.buckets exists.
do $$
begin
  if to_regclass('storage.buckets') is not null then
    execute $sql$
      insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
      values ('logos', 'logos', true, 1048576, array[
        'image/png', 'image/jpeg', 'image/webp', 'image/gif',
        'image/x-icon', 'image/vnd.microsoft.icon', 'image/svg+xml'
      ])
      on conflict (id) do nothing
    $sql$;
  end if;
end
$$;
