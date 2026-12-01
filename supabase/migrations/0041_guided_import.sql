-- The guided Harvest import: one import at a time per workspace, the run's outcome on its row,
-- and mapping imported tasks onto the standard list from the import screen, with undo.
--
-- 1. import_runs gains error (a plain sentence for the screen), options and summary (counts and
--    the comparison with Harvest, no names), and a unique index that allows one running import
--    per workspace. A run whose row has not changed for 10 minutes stopped without finishing
--    (its server request ended); app.claim_import_run marks such rows failed before it inserts.
-- 2. Task mapping. public.apply_task_mapping moves each imported Harvest task's entries to the
--    standard task the owner chose, per kind of project (client work, internal, time off), or
--    keeps the task as its own task in a group the owner chose. Like the standardization script
--    (0021), it sets app.task_remap, so entries keep their hours, billable flag, stored rates and
--    updated_at; the entry aggregates are compared before and after and any difference rolls the
--    whole call back. Project task lists become the standard list for their kind (kept tasks are
--    in it). Merged tasks are archived with merged_into. An audit_log row records the counts.
-- 3. public.undo_task_mapping restores the latest mapping exactly: each entry's task and original
--    task, the project task links of projects that existed then, and the mapped tasks' archive
--    state, group and standard flag. public.dismiss_task_mapping ends the option to undo.
-- 4. public.use_task_template replaces the workspace's client work standard tasks with a named
--    list (src/domain/tasks/templates.ts), such as "Paid media". It refuses once an entry, an
--    entry's original task or a running timer uses one of the tasks it would remove, so it never
--    changes logged time. Internal and time off tasks are not touched. A freshly imported
--    workspace qualifies: imported entries are on the imported tasks until they are mapped.
-- 5. All of these, and public.imported_task_usage and public.task_mapping_status, are owner only
--    and refuse a workspace scheduled for deletion.

----------------------------------------------------------------------------------------------
-- Import runs
----------------------------------------------------------------------------------------------

alter table public.import_runs
  add column error text check (error is null or char_length(error) <= 500),
  add column options jsonb not null default '{}' check (jsonb_typeof(options) = 'object'),
  add column summary jsonb check (summary is null or jsonb_typeof(summary) = 'object');

-- Rows left running by an earlier version stop counting as running.
update public.import_runs
   set status = 'failed', finished_at = coalesce(finished_at, now()),
       error = 'The import stopped before it finished. Nothing was saved.'
 where status = 'running';

create unique index import_runs_one_running on public.import_runs (workspace_id) where status = 'running';

-- Inserts a running import row for the caller's server request, after marking a row that has
-- not changed for 10 minutes as stopped. Raises import_running when another import runs.
-- Called by the server with the service connection, which has already checked the caller is an
-- owner; not granted to people.
create function app.claim_import_run(p_id uuid, p_ws uuid, p_member uuid, p_options jsonb) returns void
  language plpgsql volatile security definer set search_path = ''
as $$
begin
  update public.import_runs
     set status = 'failed', finished_at = now(),
         error = 'The import stopped before it finished, so nothing was saved. Run it again.'
   where workspace_id = p_ws and status = 'running' and updated_at < now() - interval '10 minutes';
  begin
    insert into public.import_runs (id, workspace_id, member_id, dry_run, options)
    values (p_id, p_ws, p_member, false, coalesce(p_options, '{}'));
  exception when unique_violation then
    raise exception 'An import is already running in this workspace.' using errcode = 'P0001', hint = 'import_running';
  end;
end
$$;

revoke execute on function app.claim_import_run(uuid, uuid, uuid, jsonb) from public;
grant execute on function app.claim_import_run(uuid, uuid, uuid, jsonb) to service_role;

----------------------------------------------------------------------------------------------
-- Task mapping records
----------------------------------------------------------------------------------------------

alter table app.task_standardization_runs
  add column kind text not null default 'plan' check (kind in ('plan', 'import_mapping')),
  add column dismissed_at timestamptz;

alter table app.task_standardization_tasks add column group_id uuid, add column sort_order int;

-- Each entry a mapping moved: its task and original task before, and the task it moved to.
create table app.task_mapping_entries (
  run_id uuid not null references app.task_standardization_runs (id) on delete cascade,
  entry_id uuid not null,
  task_id uuid not null,
  original_task_id uuid,
  new_task_id uuid not null,
  minutes int not null,
  primary key (run_id, entry_id)
);

revoke all on app.task_mapping_entries from public, anon, authenticated;

----------------------------------------------------------------------------------------------
-- Helpers
----------------------------------------------------------------------------------------------

-- The caller must be an active owner of ws, and ws must not be scheduled for deletion.
create function app.require_import_owner(ws uuid) returns void
  language plpgsql stable security definer set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  if app.role_in(ws) is distinct from 'owner' then
    raise exception 'Only an owner can import from Harvest or change the standard task list.' using errcode = '42501';
  end if;
  if app.workspace_is_pending(ws) then
    raise exception 'This workspace is scheduled for deletion and is read-only. An owner can cancel the deletion in Settings.'
      using errcode = 'P0001', hint = 'workspace_pending_deletion';
  end if;
end
$$;

-- Counts, sums and digests of every entry field other than the task, and of the stored rates.
create function app.entry_aggregates(ws uuid) returns jsonb
  language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'entries', (select count(*) from public.time_entries where workspace_id = ws),
    'minutes', (select coalesce(sum(minutes), 0) from public.time_entries where workspace_id = ws),
    'billable', (select coalesce(sum(minutes) filter (where billable), 0) from public.time_entries where workspace_id = ws),
    'entries_digest', (select md5(coalesce(string_agg(concat_ws('|', id, member_id, project_id, entry_date, minutes, note,
        starts_at, ends_at, billable, source, harvest_id, updated_at), ',' order by id), ''))
      from public.time_entries where workspace_id = ws),
    'money_digest', (select md5(coalesce(string_agg(entry_id || ':' || billable_rate_cents, ',' order by entry_id), ''))
      from public.time_entry_money where workspace_id = ws),
    'cost_digest', (select md5(coalesce(string_agg(entry_id || ':' || cost_rate_cents, ',' order by entry_id), ''))
      from public.time_entry_costs where workspace_id = ws)
  )
$$;

create function app.task_kind_of_group(p_group uuid) returns text
  language sql stable security definer set search_path = ''
as $$
  select case g.kind when 'internal' then 'internal' when 'time_off' then 'time_off' else 'client' end
  from public.task_groups g where g.id = p_group
$$;

revoke execute on function app.require_import_owner(uuid), app.entry_aggregates(uuid), app.task_kind_of_group(uuid) from public;

----------------------------------------------------------------------------------------------
-- Imported tasks not yet on the standard list
----------------------------------------------------------------------------------------------

-- One row per imported task that is active, not standard and not merged, and per kind of project
-- it has entries on (kind null for a task with no entries), with entries and minutes.
create function public.imported_task_usage(ws uuid)
  returns table (task_id uuid, name text, kind text, entries bigint, minutes bigint)
  language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_import_owner(ws);
  return query
  select t.id, t.name, u.kind, coalesce(u.entries, 0), coalesce(u.minutes, 0)
  from public.tasks t
  left join lateral (
    select app.project_kind(p.type) as kind, count(*) as entries, sum(e.minutes)::bigint as minutes
    from public.time_entries e join public.projects p on p.id = e.project_id
    where e.workspace_id = ws and e.task_id = t.id
    group by 1
  ) u on true
  where t.workspace_id = ws and t.harvest_id is not null and not t.is_standard
    and t.merged_into is null and t.archived_at is null
  order by coalesce(u.minutes, 0) desc, t.name;
end
$$;

-- The latest task mapping of ws that can still be undone, or null.
create function public.task_mapping_status(ws uuid) returns jsonb
  language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_import_owner(ws);
  return (
    select jsonb_build_object('run_id', r.id, 'created_at', r.created_at, 'detail', r.detail - 'task_ids')
    from app.task_standardization_runs r
    where r.workspace_id = ws and r.kind = 'import_mapping' and r.reverted_at is null and r.dismissed_at is null
      and not exists (select 1 from app.task_standardization_runs n
                      where n.workspace_id = ws and n.reverted_at is null and n.created_at > r.created_at)
    order by r.created_at desc limit 1
  );
end
$$;

----------------------------------------------------------------------------------------------
-- Apply
----------------------------------------------------------------------------------------------

-- mapping: [{ "task_id": uuid, "kind": "client" | "internal" | "time_off",
--             "target_id": uuid (a standard task of that kind) | "keep_group_id": uuid }]
-- Every (task, kind) pair with entries of each listed task must be in the mapping.
create function public.apply_task_mapping(ws uuid, mapping jsonb) returns jsonb
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_run uuid;
  v_before jsonb;
  v_after jsonb;
  v_actor uuid;
  v_bad text;
  v_moved int;
  v_minutes bigint;
  v_kept int;
  v_archived int;
  v_relinked int;
  v_timers int;
  v_detail jsonb;
begin
  perform app.require_import_owner(ws);
  if jsonb_typeof(mapping) is distinct from 'array' or jsonb_array_length(mapping) = 0 then
    raise exception 'Choose a standard task or a group for each imported task.' using errcode = '22023';
  end if;
  perform set_config('app.task_remap', 'on', true);
  lock table public.time_entries, public.project_tasks, public.tasks, public.timers in share row exclusive mode;
  v_actor := app.member_in(ws);

  drop table if exists pg_temp.task_map;
  create temporary table task_map on commit drop as
    select x.task_id, x.kind, x.target_id, x.keep_group_id
    from jsonb_to_recordset(mapping) as x(task_id uuid, kind text, target_id uuid, keep_group_id uuid);

  -- Each row names an imported task that is not mapped yet, a kind, and one choice.
  select coalesce(t.name, m.task_id::text) into v_bad
  from pg_temp.task_map m
  left join public.tasks t on t.id = m.task_id and t.workspace_id = ws
  where t.id is null or t.harvest_id is null or t.is_standard or t.merged_into is not null or t.archived_at is not null
     or m.kind is null or m.kind not in ('client', 'internal', 'time_off')
     or (m.target_id is null) = (m.keep_group_id is null)
  limit 1;
  if v_bad is not null then
    raise exception 'The task % is already mapped or the mapping is incomplete. Reload the page and try again.', v_bad
      using errcode = '22023';
  end if;
  if exists (select 1 from pg_temp.task_map group by task_id, kind having count(*) > 1) then
    raise exception 'A task is listed twice for the same kind of project. Reload the page and try again.' using errcode = '22023';
  end if;
  select t.name into v_bad from pg_temp.task_map m join public.tasks t on t.id = m.task_id
  where m.keep_group_id is not null group by t.id, t.name having count(distinct m.keep_group_id) > 1 limit 1;
  if v_bad is not null then
    raise exception 'Choose one group for %.', v_bad using errcode = '22023';
  end if;
  -- Targets are active standard tasks of the row's kind; groups are the workspace's of that kind.
  select t.name into v_bad from pg_temp.task_map m join public.tasks t on t.id = m.task_id
  left join public.tasks s on s.id = m.target_id and s.workspace_id = ws and s.is_standard and s.archived_at is null
  where m.target_id is not null and (s.id is null or app.task_kind_of_group(s.group_id) is distinct from m.kind)
  limit 1;
  if v_bad is not null then
    raise exception 'The standard task chosen for % is not on the list for that kind of project.', v_bad using errcode = '22023';
  end if;
  select t.name into v_bad from pg_temp.task_map m join public.tasks t on t.id = m.task_id
  left join public.task_groups g on g.id = m.keep_group_id and g.workspace_id = ws
  where m.keep_group_id is not null and (g.id is null or app.task_kind_of_group(g.id) is distinct from m.kind)
  limit 1;
  if v_bad is not null then
    raise exception 'The group chosen for % is not a group for that kind of project.', v_bad using errcode = '22023';
  end if;
  -- Every kind of project a listed task has entries on is covered.
  select t.name into v_bad
  from public.time_entries e
  join public.projects p on p.id = e.project_id
  join public.tasks t on t.id = e.task_id
  where e.workspace_id = ws and e.task_id in (select task_id from pg_temp.task_map)
    and not exists (select 1 from pg_temp.task_map m where m.task_id = e.task_id and m.kind = app.project_kind(p.type))
  limit 1;
  if v_bad is not null then
    raise exception 'Choose where the entries of % go for each kind of project it is used on.', v_bad using errcode = '22023';
  end if;

  v_before := app.entry_aggregates(ws);

  -- The state before, for undo.
  insert into app.task_standardization_runs (workspace_id, kind) values (ws, 'import_mapping') returning id into v_run;
  insert into app.task_standardization_links (run_id, project_id, task_id, billable, created_at)
    select v_run, project_id, task_id, billable, created_at from public.project_tasks where workspace_id = ws;
  insert into app.task_standardization_tasks (run_id, task_id, created_by_run, archived_at, merged_into, is_standard, group_id, sort_order)
    select v_run, id, false, archived_at, merged_into, is_standard, group_id, sort_order from public.tasks where workspace_id = ws;
  insert into app.task_standardization_timers (run_id, member_id, task_id)
    select v_run, member_id, task_id from public.timers where workspace_id = ws;

  -- Entries.
  insert into app.task_mapping_entries (run_id, entry_id, task_id, original_task_id, new_task_id, minutes)
    select v_run, e.id, e.task_id, e.original_task_id, m.target_id, e.minutes
    from public.time_entries e
    join public.projects p on p.id = e.project_id
    join pg_temp.task_map m on m.task_id = e.task_id and m.kind = app.project_kind(p.type)
    where e.workspace_id = ws and m.target_id is not null;
  update public.time_entries e
     set original_task_id = coalesce(e.original_task_id, e.task_id), task_id = s.new_task_id
    from app.task_mapping_entries s
   where s.run_id = v_run and e.id = s.entry_id and e.workspace_id = ws;
  get diagnostics v_moved = row_count;
  select coalesce(sum(minutes), 0) into v_minutes from app.task_mapping_entries where run_id = v_run;

  -- Running timers.
  update public.timers x set task_id = m.target_id
    from public.projects p, pg_temp.task_map m
   where x.workspace_id = ws and p.id = x.project_id and m.task_id = x.task_id
     and m.kind = app.project_kind(p.type) and m.target_id is not null;
  get diagnostics v_timers = row_count;

  -- Kept tasks join the standard list in their group, last in it.
  with keep as (
    select distinct m.task_id, m.keep_group_id from pg_temp.task_map m where m.keep_group_id is not null
  ), numbered as (
    select k.task_id, k.keep_group_id,
      (select coalesce(max(o.sort_order), 0) from public.tasks o where o.workspace_id = ws and o.group_id = k.keep_group_id)
        + row_number() over (partition by k.keep_group_id order by t.name) as sort_order
    from keep k join public.tasks t on t.id = k.task_id
  )
  update public.tasks t set group_id = n.keep_group_id, is_standard = true, sort_order = n.sort_order
    from numbered n where t.id = n.task_id and t.workspace_id = ws;
  get diagnostics v_kept = row_count;

  -- Tasks with no kept kind are archived, merged into the standard task that took most of their
  -- minutes (or the first chosen target when they had no entries).
  with moved as (
    select s.task_id, s.new_task_id, sum(s.minutes) as minutes from app.task_mapping_entries s
    where s.run_id = v_run group by 1, 2
  ), best as (
    select m.task_id,
      coalesce(
        (select mv.new_task_id from moved mv where mv.task_id = m.task_id order by mv.minutes desc, mv.new_task_id limit 1),
        (select m2.target_id from pg_temp.task_map m2 where m2.task_id = m.task_id and m2.target_id is not null
          order by m2.kind limit 1)
      ) as into_id
    from (select distinct task_id from pg_temp.task_map) m
    where not exists (select 1 from pg_temp.task_map k where k.task_id = m.task_id and k.keep_group_id is not null)
  )
  update public.tasks t set archived_at = coalesce(t.archived_at, now()), merged_into = b.into_id
    from best b where t.id = b.task_id and t.workspace_id = ws;
  get diagnostics v_archived = row_count;

  -- Project task lists: the standard list for each project's kind, kept tasks included.
  v_relinked := app.apply_standard_tasks_core(ws, null, true);

  v_after := app.entry_aggregates(ws);
  if v_after is distinct from v_before then
    raise exception 'Nothing was changed, because an entry''s hours, billable flag or stored rate would have changed.'
      using errcode = 'P0001';
  end if;

  v_detail := jsonb_build_object(
    'entries_moved', v_moved,
    'minutes_moved', v_minutes,
    'tasks_merged', v_archived,
    'tasks_kept', v_kept,
    'timers_moved', v_timers,
    'projects_relinked', v_relinked,
    'task_ids', (select jsonb_agg(distinct task_id) from pg_temp.task_map)
  );
  update app.task_standardization_runs set detail = v_detail where id = v_run;
  insert into public.audit_log (workspace_id, actor_member_id, action, entity, detail)
  values (ws, v_actor, 'task_mapping_applied', 'tasks', (v_detail - 'task_ids') || jsonb_build_object('run_id', v_run));
  return (v_detail - 'task_ids') || jsonb_build_object('run_id', v_run);
end
$$;

----------------------------------------------------------------------------------------------
-- Undo and dismiss
----------------------------------------------------------------------------------------------

create function public.undo_task_mapping(ws uuid) returns jsonb
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_run record;
  v_before jsonb;
  v_after jsonb;
  v_entries int;
  v_links int;
  v_tasks int;
  v_detail jsonb;
begin
  perform app.require_import_owner(ws);
  perform set_config('app.task_remap', 'on', true);
  lock table public.time_entries, public.project_tasks, public.tasks, public.timers in share row exclusive mode;

  select r.id, r.created_at, r.detail into v_run
  from app.task_standardization_runs r
  where r.workspace_id = ws and r.kind = 'import_mapping' and r.reverted_at is null and r.dismissed_at is null
    and not exists (select 1 from app.task_standardization_runs n
                    where n.workspace_id = ws and n.reverted_at is null and n.created_at > r.created_at)
  order by r.created_at desc limit 1;
  if v_run.id is null then
    raise exception 'There is no task mapping to undo.' using errcode = 'P0001';
  end if;

  v_before := app.entry_aggregates(ws);

  -- Entries still on the task the mapping gave them go back to their task and original task.
  update public.time_entries e
     set task_id = s.task_id, original_task_id = s.original_task_id
    from app.task_mapping_entries s
   where s.run_id = v_run.id and e.id = s.entry_id and e.workspace_id = ws and e.task_id = s.new_task_id;
  get diagnostics v_entries = row_count;

  -- Timers that existed then and still run on a different task.
  update public.timers x set task_id = s.task_id
    from app.task_standardization_timers s
   where s.run_id = v_run.id and x.workspace_id = ws and x.member_id = s.member_id and x.task_id <> s.task_id
     and exists (select 1 from public.tasks t where t.id = s.task_id);

  -- The mapped tasks' archive state, merge, standard flag and group.
  update public.tasks t
     set archived_at = s.archived_at, merged_into = s.merged_into, is_standard = s.is_standard, group_id = s.group_id,
         sort_order = s.sort_order
    from app.task_standardization_tasks s
   where s.run_id = v_run.id and not s.created_by_run and t.workspace_id = ws and t.id = s.task_id
     and t.id in (select (jsonb_array_elements_text(v_run.detail -> 'task_ids'))::uuid);
  get diagnostics v_tasks = row_count;

  -- Projects that existed then get their task lists back; newer projects keep theirs.
  delete from public.project_tasks pt using public.projects p
   where pt.workspace_id = ws and p.id = pt.project_id and p.created_at <= v_run.created_at;
  insert into public.project_tasks (project_id, task_id, workspace_id, billable, created_at)
  select s.project_id, s.task_id, ws, s.billable, s.created_at
    from app.task_standardization_links s
    join public.projects p on p.id = s.project_id
    join public.tasks t on t.id = s.task_id
   where s.run_id = v_run.id
  on conflict (project_id, task_id) do update set billable = excluded.billable, created_at = excluded.created_at;
  get diagnostics v_links = row_count;

  v_after := app.entry_aggregates(ws);
  if v_after is distinct from v_before then
    raise exception 'Nothing was changed, because an entry''s hours, billable flag or stored rate would have changed.'
      using errcode = 'P0001';
  end if;

  update app.task_standardization_runs set reverted_at = now() where id = v_run.id;
  v_detail := jsonb_build_object('run_id', v_run.id, 'entries_restored', v_entries, 'tasks_restored', v_tasks, 'links_restored', v_links);
  insert into public.audit_log (workspace_id, actor_member_id, action, entity, detail)
  values (ws, app.member_in(ws), 'task_mapping_undone', 'tasks', v_detail);
  return v_detail;
end
$$;

create function public.dismiss_task_mapping(ws uuid) returns void
  language plpgsql volatile security definer set search_path = ''
as $$
begin
  perform app.require_import_owner(ws);
  update app.task_standardization_runs set dismissed_at = now()
   where workspace_id = ws and kind = 'import_mapping' and reverted_at is null and dismissed_at is null;
end
$$;

----------------------------------------------------------------------------------------------
-- Choose a standard list
----------------------------------------------------------------------------------------------

-- template_tasks: [{ "name", "description", "group", "sort_order", "billable" }], client work only.
create function public.use_task_template(ws uuid, template_tasks jsonb) returns jsonb
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_old uuid[];
  v_bad text;
  v_deleted int;
  v_archived int;
  v_added int;
  v_relinked int;
  v_detail jsonb;
begin
  perform app.require_import_owner(ws);
  if jsonb_typeof(template_tasks) is distinct from 'array' or jsonb_array_length(template_tasks) not between 1 and 60 then
    raise exception 'Choose a task list.' using errcode = '22023';
  end if;
  lock table public.time_entries, public.project_tasks, public.tasks, public.timers in share row exclusive mode;

  drop table if exists pg_temp.template_tasks;
  create temporary table template_tasks on commit drop as
    select btrim(x.name) as name, nullif(btrim(coalesce(x.description, '')), '') as description, btrim(x."group") as grp,
           coalesce(x.sort_order, 0) as sort_order, coalesce(x.billable, true) as billable
    from jsonb_to_recordset(template_tasks) as x(name text, description text, "group" text, sort_order int, billable boolean);
  if exists (select 1 from pg_temp.template_tasks where coalesce(name, '') = '' or char_length(name) > 80
               or coalesce(grp, '') = '' or char_length(coalesce(description, '')) > 300)
     or (select count(distinct lower(name)) from pg_temp.template_tasks) <> (select count(*) from pg_temp.template_tasks) then
    raise exception 'The task list is not valid.' using errcode = '22023';
  end if;
  -- A group of another kind with a template group's name would mix kinds.
  select g.name into v_bad from public.task_groups g join pg_temp.template_tasks t on lower(g.name) = lower(t.grp)
  where g.workspace_id = ws and g.kind <> 'client_work' limit 1;
  if v_bad is not null then
    raise exception 'The group % is not a client work group, so this list cannot use it.', v_bad using errcode = '22023';
  end if;

  select coalesce(array_agg(t.id), '{}') into v_old
  from public.tasks t left join public.task_groups g on g.id = t.group_id
  where t.workspace_id = ws and t.is_standard and t.archived_at is null and coalesce(g.kind, 'client_work') = 'client_work';

  if exists (select 1 from public.time_entries e where e.workspace_id = ws
               and (e.task_id = any (v_old) or e.original_task_id = any (v_old)))
     or exists (select 1 from public.timers x where x.workspace_id = ws and x.task_id = any (v_old)) then
    raise exception 'Time is already logged to the current standard list, so it cannot be replaced. Rename, add or archive tasks on the Tasks screen instead.'
      using errcode = 'P0001', hint = 'template_in_use';
  end if;

  -- Old client work tasks: deleted, or archived and taken off the list when a remembered calendar
  -- assignment still names them.
  update public.tasks t set archived_at = now(), is_standard = false
   where t.id = any (v_old) and exists (select 1 from public.calendar_rules r where r.task_id = t.id);
  get diagnostics v_archived = row_count;
  delete from public.tasks t where t.id = any (v_old) and t.is_standard;
  get diagnostics v_deleted = row_count;

  insert into public.task_groups (workspace_id, name, kind, sort_order)
  select distinct on (lower(t.grp)) ws, t.grp, 'client_work',
    (select coalesce(max(g.sort_order), 0) from public.task_groups g where g.workspace_id = ws) + 1
  from pg_temp.template_tasks t
  where not exists (select 1 from public.task_groups g where g.workspace_id = ws and lower(g.name) = lower(t.grp))
  on conflict do nothing;

  insert into public.tasks (workspace_id, name, description, group_id, sort_order, billable_default, add_to_new_projects, is_standard)
  select ws, t.name, t.description, g.id, t.sort_order, t.billable, false, true
  from pg_temp.template_tasks t join public.task_groups g on g.workspace_id = ws and lower(g.name) = lower(t.grp);
  get diagnostics v_added = row_count;

  v_relinked := app.apply_standard_tasks_core(ws, null, true);

  v_detail := jsonb_build_object('tasks_removed', v_deleted + v_archived, 'tasks_added', v_added, 'projects_relinked', v_relinked);
  insert into public.audit_log (workspace_id, actor_member_id, action, entity, detail)
  values (ws, app.member_in(ws), 'task_template_used', 'tasks', v_detail);
  return v_detail;
end
$$;

----------------------------------------------------------------------------------------------
-- Grants
----------------------------------------------------------------------------------------------

revoke execute on function
  public.imported_task_usage(uuid), public.task_mapping_status(uuid), public.apply_task_mapping(uuid, jsonb),
  public.undo_task_mapping(uuid), public.dismiss_task_mapping(uuid), public.use_task_template(uuid, jsonb)
  from public, anon;
grant execute on function
  public.imported_task_usage(uuid), public.task_mapping_status(uuid), public.apply_task_mapping(uuid, jsonb),
  public.undo_task_mapping(uuid), public.dismiss_task_mapping(uuid), public.use_task_template(uuid, jsonb)
  to authenticated;
