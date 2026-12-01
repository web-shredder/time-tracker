-- An installation can limit who may create a workspace. The default is open, which suits a
-- self-hosted installation with one team. When set to 'invite', only listed email addresses
-- may create a workspace; everyone else can still join workspaces they were invited to.
create table app.install_settings (
  id boolean primary key default true check (id),
  workspace_creation text not null default 'open' check (workspace_creation in ('open', 'invite'))
);
insert into app.install_settings (id) values (true) on conflict do nothing;

create table app.workspace_creators (
  email citext primary key,
  added_at timestamptz not null default now()
);

revoke all on app.install_settings, app.workspace_creators from public, anon, authenticated;

create or replace function app.may_create_workspace() returns boolean
  language sql stable security definer set search_path = ''
as $$
  select
    coalesce((select s.workspace_creation from app.install_settings s where s.id), 'open') = 'open'
    or exists (
      select 1
        from auth.users u
        join app.workspace_creators c on lower(c.email::text) = lower(u.email::text)
       where u.id = auth.uid() and u.email_confirmed_at is not null
    )
$$;
revoke execute on function app.may_create_workspace() from public, anon;
grant execute on function app.may_create_workspace() to authenticated;

create or replace function public.may_create_workspace() returns boolean
  language sql stable security invoker set search_path = ''
as $$ select app.may_create_workspace() $$;
revoke execute on function public.may_create_workspace() from public, anon;
grant execute on function public.may_create_workspace() to authenticated;

-- Security definer, so the inner function needs no grant to signed-in people; auth.uid() is
-- still the caller's, because it reads the request's claims.
create or replace function public.create_workspace(name text, slug text) returns uuid
  language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not app.may_create_workspace() then
    raise exception 'New workspaces are by invitation on this installation.' using errcode = '42501';
  end if;
  return app.create_workspace(name, slug);
end;
$$;
revoke execute on function public.create_workspace(text, text) from public, anon;
grant execute on function public.create_workspace(text, text) to authenticated;
-- The inner function is reachable only through the wrapper above.
revoke execute on function app.create_workspace(text, text) from authenticated;
