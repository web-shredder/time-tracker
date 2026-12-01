-- A project's type may change after it is created, between retainer, fixed fee and hourly only,
-- and only by an owner or admin (changeProjectType in src/server/projects.ts, the project's Edit
-- dialog and the assistant's project change). The projects_update policy lets a manager edit the
-- projects they manage, so this trigger holds the type rule for every signed-in caller. Service
-- role jobs (imports) carry no user and are not checked.

create function app.check_project_type_change() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if new.type is distinct from old.type and auth.uid() is not null then
    if coalesce(app.role_in(new.workspace_id) in ('owner', 'admin'), false) is not true then
      raise exception 'Only an owner or admin can change a project''s type.' using errcode = 'P0001';
    end if;
    if old.type not in ('retainer', 'fixed_fee', 'hourly') or new.type not in ('retainer', 'fixed_fee', 'hourly') then
      raise exception 'Only a retainer, fixed-fee or hourly project can change type, to one of those.' using errcode = 'P0001';
    end if;
  end if;
  return new;
end
$$;

revoke execute on function app.check_project_type_change() from public;

create trigger projects_type_change
  before update of type on public.projects
  for each row execute function app.check_project_type_change();
