-- Task groups as records.
--
-- 1. task_groups: a workspace's task groups with a name, an order and a kind (client work,
--    internal or time off). The kind decides which projects' standard list holds the group's
--    tasks, so a renamed group keeps its kind. Each workspace gets the seven standard groups
--    (src/domain/tasks/standard.ts, TASK_GROUPS); any other group name already on a task becomes a
--    client work group after them.
-- 2. tasks.group_id points at the task's group (same-workspace reference). A group that still has
--    tasks cannot be deleted. tasks.task_group, the text the standard list (0021) wrote, stays as
--    a copy of the group's name, kept in step by triggers: choosing a group writes its name;
--    writing a name (the standardization script and the Harvest import do) points the task at the
--    group with that name, creating it when the caller may; renaming a group renames it on its
--    tasks. Readers that need the kind or the order read task_groups.
-- 3. project_task_group_hides: the groups a project hides from its task picker. The tasks stay on
--    the project, so history and reports are unchanged, and a task the person used on the project
--    in the last 30 days still shows under Recent (src/domain/tasks/picker.ts, pickerTasks).
-- 4. Policies: every member reads groups and hides; owners and admins write groups; hides are
--    written by owners, admins and a manager on the projects they manage (app.can_edit_project).
-- 5. app.standard_target reads the group's kind in place of the group's name. A new workspace
--    gets the standard groups from a trigger on workspaces, and create_workspace points its
--    standard tasks at them.

create type public.task_group_kind as enum ('client_work', 'internal', 'time_off');

create table public.task_groups (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 40),
  kind public.task_group_kind not null default 'client_work',
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  unique (workspace_id, id)
);
create unique index task_groups_name_key on public.task_groups (workspace_id, lower(name));

alter table public.tasks
  add column group_id uuid,
  add constraint tasks_group_fkey foreign key (workspace_id, group_id)
    references public.task_groups (workspace_id, id);
create index tasks_group_idx on public.tasks (group_id) where group_id is not null;

create table public.project_task_group_hides (
  project_id uuid not null,
  group_id uuid not null,
  workspace_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (project_id, group_id),
  foreign key (workspace_id, project_id) references public.projects (workspace_id, id) on delete cascade,
  foreign key (workspace_id, group_id) references public.task_groups (workspace_id, id) on delete cascade
);

alter table public.task_groups enable row level security;
alter table public.project_task_group_hides enable row level security;

revoke all on public.task_groups, public.project_task_group_hides from anon, authenticated;
grant select, insert, update, delete on public.task_groups to authenticated;
grant select, insert, delete on public.project_task_group_hides to authenticated;
grant all on public.task_groups, public.project_task_group_hides to service_role;

create policy task_groups_select on public.task_groups for select to authenticated
  using (app.role_in(workspace_id) is not null);
create policy task_groups_insert on public.task_groups for insert to authenticated
  with check (app.role_in(workspace_id) in ('owner', 'admin'));
create policy task_groups_update on public.task_groups for update to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin'))
  with check (app.role_in(workspace_id) in ('owner', 'admin'));
create policy task_groups_delete on public.task_groups for delete to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin'));

create policy project_task_group_hides_select on public.project_task_group_hides for select to authenticated
  using (app.role_in(workspace_id) is not null);
create policy project_task_group_hides_insert on public.project_task_group_hides for insert to authenticated
  with check (app.can_edit_project(workspace_id, project_id));
create policy project_task_group_hides_delete on public.project_task_group_hides for delete to authenticated
  using (app.can_edit_project(workspace_id, project_id));

create trigger block_workspace_move before update of workspace_id on public.task_groups
  for each row execute function app.block_workspace_move();
create trigger block_workspace_move before update of workspace_id on public.project_task_group_hides
  for each row execute function app.block_workspace_move();

----------------------------------------------------------------------------------------------
-- Existing workspaces: the standard groups, other names after them, and tasks pointed at them
----------------------------------------------------------------------------------------------

-- The kind of a group from its name, for names written before groups were records.
create function app.task_group_kind_of(p_name text) returns public.task_group_kind
  language sql immutable set search_path = ''
as $$
  select case p_name when 'Internal' then 'internal' when 'Time off' then 'time_off' else 'client_work' end::public.task_group_kind
$$;

-- The order of the standard groups; other names sort after them.
create function app.standard_group_order(p_name text) returns int
  language sql immutable set search_path = ''
as $$
  select coalesce(array_position(array['Plan', 'Create', 'Optimize', 'Measure', 'Run the account', 'Internal', 'Time off'], p_name), 0)
$$;

grant execute on function app.task_group_kind_of(text), app.standard_group_order(text) to authenticated, service_role;

-- Adds the seven standard groups to a workspace.
create function app.add_standard_task_groups(p_ws uuid) returns void
  language sql volatile security definer set search_path = ''
as $$
  insert into public.task_groups (workspace_id, name, kind, sort_order)
  select p_ws, s.name, app.task_group_kind_of(s.name), s.ord
  from unnest(array['Plan', 'Create', 'Optimize', 'Measure', 'Run the account', 'Internal', 'Time off'])
    with ordinality as s(name, ord)
  on conflict do nothing
$$;

-- after insert on workspaces: a new workspace starts with the standard groups.
create function app.workspace_task_groups() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  perform app.add_standard_task_groups(new.id);
  return null;
end
$$;

revoke execute on function app.add_standard_task_groups(uuid), app.workspace_task_groups() from public;

create trigger workspaces_standard_task_groups
  after insert on public.workspaces
  for each row execute function app.workspace_task_groups();

select app.add_standard_task_groups(w.id) from public.workspaces w;

insert into public.task_groups (workspace_id, name, kind, sort_order)
select x.workspace_id, x.task_group, 'client_work', 7 + row_number() over (partition by x.workspace_id order by lower(x.task_group))
from (
  select distinct t.workspace_id, btrim(t.task_group) as task_group
  from public.tasks t
  where t.task_group is not null and btrim(t.task_group) <> ''
    and app.standard_group_order(btrim(t.task_group)) = 0
) x
on conflict do nothing;

update public.tasks t set group_id = g.id
from public.task_groups g
where g.workspace_id = t.workspace_id and lower(g.name) = lower(btrim(t.task_group));

----------------------------------------------------------------------------------------------
-- tasks.task_group follows the group
----------------------------------------------------------------------------------------------

-- before insert or update of group_id or task_group on tasks. Security invoker: a group created
-- from a written name goes through task_groups' policies, so only owners, admins and server code
-- create one this way.
create function app.task_group_sync() returns trigger
  language plpgsql security invoker set search_path = ''
as $$
declare
  v_group uuid;
  v_name text;
begin
  if new.group_id is not null and (tg_op = 'INSERT' or new.group_id is distinct from old.group_id) then
    select g.name into v_name from public.task_groups g where g.id = new.group_id and g.workspace_id = new.workspace_id;
    new.task_group := v_name;
  elsif tg_op = 'UPDATE' and new.group_id is null and old.group_id is not null
        and new.task_group is not distinct from old.task_group then
    new.task_group := null;
  elsif nullif(btrim(coalesce(new.task_group, '')), '') is not null
        and (tg_op = 'INSERT' or new.task_group is distinct from old.task_group) then
    select g.id, g.name into v_group, v_name from public.task_groups g
    where g.workspace_id = new.workspace_id and lower(g.name) = lower(btrim(new.task_group));
    if v_group is null then
      insert into public.task_groups (workspace_id, name, kind, sort_order)
      select new.workspace_id, btrim(new.task_group), app.task_group_kind_of(btrim(new.task_group)),
        coalesce(max(g.sort_order), 0) + 1
      from public.task_groups g where g.workspace_id = new.workspace_id
      returning id, name into v_group, v_name;
    end if;
    new.group_id := v_group;
    new.task_group := v_name;
  elsif tg_op = 'UPDATE' and new.task_group is null and old.task_group is not null
        and new.group_id is not distinct from old.group_id then
    new.group_id := null;
  end if;
  return new;
end
$$;

revoke execute on function app.task_group_sync() from public;
grant execute on function app.task_group_sync() to authenticated, service_role;

create trigger tasks_group_sync
  before insert or update of group_id, task_group on public.tasks
  for each row execute function app.task_group_sync();

-- after update of name on task_groups: the tasks' copy of the name follows.
create function app.task_group_renamed() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if new.name is distinct from old.name then
    update public.tasks set task_group = new.name where group_id = new.id and task_group is distinct from new.name;
  end if;
  return null;
end
$$;

revoke execute on function app.task_group_renamed() from public;

create trigger task_groups_renamed
  after update of name on public.task_groups
  for each row execute function app.task_group_renamed();

----------------------------------------------------------------------------------------------
-- The standard list reads the group's kind
----------------------------------------------------------------------------------------------

create or replace function app.standard_target(p_ws uuid, p_projects uuid[])
  returns table (project_id uuid, task_id uuid, billable boolean)
  language sql stable security invoker set search_path = ''
as $$
  select p.id, t.id, t.billable_default
  from public.projects p
  join public.tasks t
    on t.workspace_id = p.workspace_id and t.is_standard and t.archived_at is null
  left join public.task_groups g on g.id = t.group_id
  where p.workspace_id = p_ws
    and p.archived_at is null
    and (p_projects is null or p.id = any (p_projects))
    and case coalesce(g.kind, 'client_work') when 'client_work' then 'client' else g.kind::text end = app.project_kind(p.type)
$$;

----------------------------------------------------------------------------------------------
-- New workspaces start with the standard groups and the standard list
----------------------------------------------------------------------------------------------

-- Creates a workspace with the caller as owner, the standard task groups and the standard task list. Returns its id.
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

  -- The standard groups were created with the workspace (trigger workspaces_standard_task_groups).
  insert into public.tasks
    (workspace_id, name, description, group_id, sort_order, billable_default, add_to_new_projects, is_standard)
  select v_ws, t.name, t.description, g.id, t.sort_order, t.billable, false, true
  from (values
    ('Account strategy', 'Roadmaps, priorities and recommendations for the client''s search, content and website work. Use Research and audits for the research behind them.', 'Plan', 1, true),
    ('Research and audits', 'Keyword, competitor and AI answer research, content audits and discovery. Use Technical SEO for crawl, indexing and speed audits.', 'Plan', 2, true),
    ('Content planning', 'Choosing topics, keeping the content calendar and writing briefs. Use Content writing for drafting the piece itself.', 'Plan', 3, true),
    ('Content writing', 'Drafting, editing and publishing pages, posts and other copy. Use On-page optimization for titles, meta descriptions and links on existing pages.', 'Create', 1, true),
    ('Website build', 'Designing, building, testing and launching website pages and features. Use Technical SEO for crawl, indexing and speed fixes.', 'Create', 2, true),
    ('On-page optimization', 'Titles, meta descriptions, headings, internal links and image alt text on existing pages. Use Content writing for new or rewritten copy.', 'Optimize', 1, true),
    ('Technical SEO', 'Crawling, indexing, redirects, page speed, structured data and Search Console errors. Use Website build for new pages or features.', 'Optimize', 2, true),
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
  ) as t(name, description, task_group, sort_order, billable)
  join public.task_groups g on g.workspace_id = v_ws and g.name = t.task_group;

  return v_ws;
end
$$;
