-- Time entries: who may set the billable flag.
--
-- Until now app.default_entry_fields filled billable from the project's task list only when an
-- insert left it null, so anyone who could write an entry could set billable to anything, and an
-- entry moved to another task kept the old task's flag. The rule is now the same as for usage
-- entries (0042, app.usage_entry_fields):
--   * billable follows the project's task setting (false on internal and time-off projects) on
--     every insert, and again whenever the entry's project or task changes;
--   * an owner, an admin, a manager of the entry's project, or server code without a session (the
--     import, the service role) may set it explicitly; their value is kept;
--   * anyone else's value is replaced by the task setting on insert, and a change to it alone is
--     ignored on update (the stored flag stays);
--   * the task remap (app.task_remap, 0021 and 0041) keeps the flag as it is.
-- updated_at is stamped as before.

create or replace function app.default_entry_fields() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  v_computed boolean;
  v_trusted boolean;
begin
  if not (tg_op = 'UPDATE' and app.task_remap_on()) then
    v_trusted := coalesce(auth.uid() is null
      or app.role_in(new.workspace_id) in ('owner', 'admin')
      or app.manages_project(new.project_id), false);

    select case
      when p.type in ('internal', 'time_off') then false
      else coalesce(pt.billable, t.billable_default, true)
    end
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
  end if;

  if tg_op = 'UPDATE' and not app.task_remap_on() then
    new.updated_at := now();
  end if;
  return new;
end
$$;
