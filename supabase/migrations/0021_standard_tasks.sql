-- The standard task list.
--
-- 1. tasks gains a description (one sentence a new person can choose by), a group for the picker,
--    an order inside the group, is_standard (part of the workspace's standard list) and
--    merged_into (the standard task an old task's entries moved to).
-- 2. time_entries gains original_task_id: the task the entry had before standardization, set once
--    by scripts/standardize-tasks.ts, null for an entry never remapped. Only that script (and the
--    Harvest import) may write it; everyone else's change is refused by a trigger.
-- 3. The task standardization is a maintenance path that changes only time_entries.task_id. It
--    sets the transaction-local setting app.task_remap = 'on', and the entry triggers then:
--      - allow the change in a closed month (block_locked_month), when nothing but the task moves;
--      - leave updated_at as it was (default_entry_fields), so the entry does not look edited;
--      - skip the rate snapshot (set_entry_money), so billable and cost rates stay exactly as stored.
--    The archived project rule (0014) already ignores updates that keep the project.
-- 4. app.task_kind and app.project_kind say which list a task and a project belong to: client work,
--    internal work or time off. src/domain/tasks/standard.ts holds the same groups.
-- 5. public.apply_standard_tasks makes projects' task lists the standard list for their kind.
-- 6. create_workspace gives a new workspace the standard list (src/domain/tasks/standard.ts) in
--    place of the eight tasks it had.
-- 7. Tables in schema app keep what the standardization changed, so --revert restores it.

----------------------------------------------------------------------------------------------
-- Columns
----------------------------------------------------------------------------------------------

alter table public.tasks
  add column description text check (description is null or char_length(description) <= 300),
  add column task_group text check (task_group is null or char_length(task_group) between 1 and 40),
  add column sort_order int,
  add column is_standard boolean not null default false,
  add column merged_into uuid,
  add constraint tasks_merged_into_not_self check (merged_into is distinct from id),
  add constraint tasks_merged_into_fkey foreign key (workspace_id, merged_into)
    references public.tasks (workspace_id, id) on delete set null (merged_into);

alter table public.time_entries
  add column original_task_id uuid,
  add constraint time_entries_original_task_fkey foreign key (workspace_id, original_task_id)
    references public.tasks (workspace_id, id);

create index time_entries_original_task_idx on public.time_entries (original_task_id)
  where original_task_id is not null;

----------------------------------------------------------------------------------------------
-- Which list a task and a project belong to
----------------------------------------------------------------------------------------------

create function app.task_kind(task_group text) returns text
  language sql immutable set search_path = ''
as $$
  select case task_group when 'Internal' then 'internal' when 'Time off' then 'time_off' else 'client' end
$$;

create function app.project_kind(project_type public.project_type) returns text
  language sql immutable set search_path = ''
as $$
  select case project_type when 'internal' then 'internal' when 'time_off' then 'time_off' else 'client' end
$$;

grant execute on function app.task_kind(text), app.project_kind(public.project_type) to authenticated, service_role;

----------------------------------------------------------------------------------------------
-- original_task_id is written only by the standardization and the import
----------------------------------------------------------------------------------------------

create function app.guard_original_task() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if coalesce(current_setting('app.task_remap', true), '') = 'on'
     or coalesce(current_setting('app.importing', true), '') = 'on' then
    return new;
  end if;
  if (tg_op = 'INSERT' and new.original_task_id is not null)
     or (tg_op = 'UPDATE' and new.original_task_id is distinct from old.original_task_id) then
    raise exception using
      message = 'original_task_locked',
      detail = 'Only the task standardization sets an entry''s original task.',
      errcode = '42501';
  end if;
  return new;
end
$$;

revoke execute on function app.guard_original_task() from public;

create trigger time_entries_guard_original_task
  before insert or update on public.time_entries
  for each row execute function app.guard_original_task();

----------------------------------------------------------------------------------------------
-- Entry triggers: the task remap path (0003, with the app.task_remap checks added)
----------------------------------------------------------------------------------------------

-- True while the standardization runs in this transaction.
create function app.task_remap_on() returns boolean
  language sql stable set search_path = ''
as $$ select coalesce(current_setting('app.task_remap', true), '') = 'on' $$;

-- before insert or update: fill billable from the project's task list, stamp updated_at.
-- The task remap keeps updated_at.
create or replace function app.default_entry_fields() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if new.billable is null then
    select case
      when p.type in ('internal', 'time_off') then false
      else coalesce(pt.billable, t.billable_default, true)
    end
    into new.billable
    from public.projects p
    left join public.project_tasks pt on pt.project_id = p.id and pt.task_id = new.task_id
    left join public.tasks t on t.id = new.task_id
    where p.id = new.project_id;
    new.billable := coalesce(new.billable, true);
  end if;
  if tg_op = 'UPDATE' and not app.task_remap_on() then
    new.updated_at := now();
  end if;
  return new;
end
$$;

-- before insert, update or delete: refuse any change that touches a locked month. The task remap
-- may change task_id and original_task_id in a locked month, and nothing else.
create or replace function app.block_locked_month() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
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

-- after insert or update: store the rates that apply on the entry's date. The task remap changes
-- no rate, so it keeps the stored rates.
create or replace function app.set_entry_money() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if app.task_remap_on() then
    return null;
  end if;
  perform app.refresh_entry_money(new.workspace_id, new.id);
  return null;
end
$$;

revoke execute on function app.task_remap_on() from public;

----------------------------------------------------------------------------------------------
-- Apply the standard list to projects
----------------------------------------------------------------------------------------------

-- The standard tasks each listed project (every active project in ws when p_projects is null)
-- should have: the workspace's standard tasks of the project's kind, with their billable default.
create function app.standard_target(p_ws uuid, p_projects uuid[])
  returns table (project_id uuid, task_id uuid, billable boolean)
  language sql stable security invoker set search_path = ''
as $$
  select p.id, t.id, t.billable_default
  from public.projects p
  join public.tasks t
    on t.workspace_id = p.workspace_id and t.is_standard and t.archived_at is null
   and app.task_kind(t.task_group) = app.project_kind(p.type)
  where p.workspace_id = p_ws
    and p.archived_at is null
    and (p_projects is null or p.id = any (p_projects))
$$;

-- Makes each listed project's task list the standard list for its kind. Links to other tasks are
-- removed. A standard task already linked keeps its billable flag unless p_reset_billable, which
-- sets each flag to the task's default. A project of a kind with no standard tasks is left as it
-- is. Returns the number of projects whose list changed.
create function app.apply_standard_tasks_core(p_ws uuid, p_projects uuid[], p_reset_billable boolean)
  returns integer
  language plpgsql volatile security invoker set search_path = ''
as $$
declare
  v_changed int;
begin
  with target as (select * from app.standard_target(p_ws, p_projects)),
  removed as (
    delete from public.project_tasks pt
    where pt.workspace_id = p_ws
      and pt.project_id in (select x.project_id from target x)
      and not exists (select 1 from target x where x.project_id = pt.project_id and x.task_id = pt.task_id)
    returning pt.project_id
  ),
  added as (
    insert into public.project_tasks (project_id, task_id, workspace_id, billable)
    select x.project_id, x.task_id, p_ws, x.billable from target x
    on conflict (project_id, task_id) do update set billable = excluded.billable
      where p_reset_billable and public.project_tasks.billable is distinct from excluded.billable
    returning project_id
  )
  select count(distinct c.project_id) into v_changed
  from (select r.project_id from removed r union all select a.project_id from added a) c;
  return v_changed;
end
$$;

revoke execute on function app.standard_target(uuid, uuid[]), app.apply_standard_tasks_core(uuid, uuid[], boolean) from public;
grant execute on function app.standard_target(uuid, uuid[]), app.apply_standard_tasks_core(uuid, uuid[], boolean)
  to authenticated, service_role;

-- For the Tasks screen. Runs as the caller, so row-level security decides which projects'
-- lists change: an owner or admin any project, a manager the projects they manage.
create function public.apply_standard_tasks(p_ws uuid, p_projects uuid[] default null) returns integer
  language plpgsql volatile security invoker set search_path = ''
as $$
begin
  if coalesce(app.role_in(p_ws) in ('owner', 'admin', 'manager'), false) is false then
    raise exception using message = 'not_allowed', detail = 'Only an owner, admin or manager can change task lists.',
      errcode = '42501';
  end if;
  if p_projects is not null then
    if exists (select 1 from unnest(p_projects) as x(id) where not app.can_edit_project(p_ws, x.id)) then
      raise exception using message = 'not_allowed', detail = 'You cannot change the task list of one of these projects.',
        errcode = '42501';
    end if;
    return app.apply_standard_tasks_core(p_ws, p_projects, false);
  end if;
  return app.apply_standard_tasks_core(
    p_ws,
    array(select p.id from public.projects p
          where p.workspace_id = p_ws and p.archived_at is null and app.can_edit_project(p_ws, p.id)),
    false
  );
end
$$;

revoke execute on function public.apply_standard_tasks(uuid, uuid[]) from public, anon;
grant execute on function public.apply_standard_tasks(uuid, uuid[]) to authenticated;

----------------------------------------------------------------------------------------------
-- What the standardization changed, for --revert. Server-side only.
----------------------------------------------------------------------------------------------

create table app.task_standardization_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  created_at timestamptz not null default now(),
  reverted_at timestamptz,
  detail jsonb not null default '{}'
);

-- Every project task link of the workspace before the run.
create table app.task_standardization_links (
  run_id uuid not null references app.task_standardization_runs (id) on delete cascade,
  project_id uuid not null,
  task_id uuid not null,
  billable boolean,
  created_at timestamptz not null,
  primary key (run_id, project_id, task_id)
);

-- Every task of the workspace before the run, and the tasks the run created.
create table app.task_standardization_tasks (
  run_id uuid not null references app.task_standardization_runs (id) on delete cascade,
  task_id uuid not null,
  created_by_run boolean not null,
  archived_at timestamptz,
  merged_into uuid,
  is_standard boolean not null,
  primary key (run_id, task_id)
);

-- Running timers before the run.
create table app.task_standardization_timers (
  run_id uuid not null references app.task_standardization_runs (id) on delete cascade,
  member_id uuid not null,
  task_id uuid not null,
  primary key (run_id, member_id)
);

revoke all on app.task_standardization_runs, app.task_standardization_links, app.task_standardization_tasks,
  app.task_standardization_timers from public, anon, authenticated;

----------------------------------------------------------------------------------------------
-- New workspaces start with the standard list
----------------------------------------------------------------------------------------------

-- Creates a workspace with the caller as owner and the standard task list. Returns its id.
create or replace function app.create_workspace(name text, slug text) returns uuid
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

  insert into public.tasks
    (workspace_id, name, description, task_group, sort_order, billable_default, add_to_new_projects, is_standard)
  select v_ws, t.name, t.description, t.task_group, t.sort_order, t.billable, false, true
  from (values
    ('Account strategy', 'Roadmaps, priorities and recommendations for the client''s search, content and website work. Use Research and audits for the research behind them.', 'Plan', 1, true),
    ('Research and audits', 'Keyword, competitor and AI answer research, content audits and discovery. Use Technical SEO for crawl, indexing and speed audits.', 'Plan', 2, true),
    ('Content planning', 'Choosing topics, keeping the content calendar and writing briefs. Use Content writing for drafting the piece itself.', 'Plan', 3, true),
    ('Content writing', 'Drafting, editing and publishing pages, posts and other copy. Use On-page optimization for titles, meta descriptions and links on existing pages.', 'Create', 1, true),
    ('Website build', 'Designing, building, testing and launching website pages and features. Use Technical SEO for crawl, indexing and speed fixes.', 'Create', 2, true),
    ('On-page optimization', 'Titles, meta descriptions, headings, internal links and image alt text on existing pages. Use Content writing for new or rewritten copy.', 'Optimize', 1, true),
    ('Technical SEO', 'Crawling, indexing, redirects, site speed, structured data and Search Console errors. Use Website build for new pages or features.', 'Optimize', 2, true),
    ('Local listings', 'Google Business Profile posts and edits, listing tools and reviews for each location. Use Content writing for location pages on the website.', 'Optimize', 3, true),
    ('Analytics setup', 'Setting up tracking, tags, data connections and dashboards. Use Reporting and analysis for reading the numbers.', 'Measure', 1, true),
    ('Reporting and analysis', 'Preparing reports and looking into changes in traffic, rankings, AI answers and leads. Use Analytics setup for building the tracking or dashboard.', 'Measure', 2, true),
    ('Client meetings', 'Meetings with the client, including preparation and notes. Use Project management for team check-ins about the account.', 'Run the account', 1, true),
    ('Client communication', 'Email, Slack and comments with the client outside meetings. Use Client meetings for scheduled calls.', 'Run the account', 2, true),
    ('Project management', 'Planning and assigning work, updating Asana and trackers, and team check-ins about the account. Use Client communication for messages to the client.', 'Run the account', 3, true),
    ('Internal meetings', 'Team meetings, one-on-ones and internal workshops. Use Training and learning for courses and trainings.', 'Internal', 1, false),
    ('Admin and operations', 'Email, planning your day, logging time, billing and office tasks. Use Internal meetings for meetings.', 'Internal', 2, false),
    ('Sales and proposals', 'Calls with prospects and partners, estimates, proposals and statements of work. Use Marketing for work that promotes the agency to everyone.', 'Internal', 3, false),
    ('Marketing', 'Content, social posts, website updates and events that promote the agency. Use Sales and proposals for work on one prospect.', 'Internal', 4, false),
    ('Training and learning', 'Courses, trainings, industry news and reading that build skills. Use Internal meetings for regular team meetings.', 'Internal', 5, false),
    ('Product and tools', 'Building and improving internal software, automations and tools. Use Admin and operations for setting up accounts or paying for tools.', 'Internal', 6, false),
    ('Hiring', 'Job posts, candidate research, interviews and onboarding new people. Use Internal meetings for regular one-on-ones.', 'Internal', 7, false),
    ('Vacation', 'Paid time off you plan, including personal days. Use Sick for illness and medical appointments.', 'Time off', 1, false),
    ('Sick', 'Illness and medical or dental appointments. Use Vacation for planned time off.', 'Time off', 2, false),
    ('Holiday', 'Days the company is closed. Use Vacation for days you choose to take off.', 'Time off', 3, false),
    ('Other leave', 'Bereavement, jury duty, parental leave and other approved leave. Use Vacation for regular time off.', 'Time off', 4, false)
  ) as t(name, description, task_group, sort_order, billable);

  return v_ws;
end
$$;
