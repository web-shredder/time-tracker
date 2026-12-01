-- Last owner. A workspace keeps at least one active owner who can sign in.
-- Demoting, archiving or deleting an active owner is refused when no other active owner with a
-- linked account would remain. Deleting the workspace itself still cascades: the trigger skips
-- rows whose workspace is already gone.

create function app.guard_last_owner() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  v_removes boolean;
begin
  if tg_op = 'DELETE' then
    v_removes := true;
  else
    v_removes := new.role <> 'owner' or new.archived_at is not null;
  end if;

  if old.role <> 'owner' or old.archived_at is not null or not v_removes then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  -- Serialize owner changes in one workspace, and let a workspace delete cascade.
  perform 1 from public.workspaces w where w.id = old.workspace_id for update;
  if not found then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  if not exists (
    select 1 from public.members m
    where m.workspace_id = old.workspace_id
      and m.id <> old.id
      and m.role = 'owner'
      and m.archived_at is null
      and m.user_id is not null
  ) then
    raise exception 'A workspace needs at least one owner. Make another person an owner first.'
      using errcode = 'P0001';
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end
$$;

revoke execute on function app.guard_last_owner() from public;

create trigger members_guard_last_owner
  before update or delete on public.members
  for each row execute function app.guard_last_owner();
