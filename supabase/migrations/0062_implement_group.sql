-- The Implement group: putting approved work live.
--
-- 1. Implement becomes the fourth standard group, after Optimize. A new workspace gets eight
--    groups (src/domain/tasks/standard.ts, TASK_GROUPS).
-- 2. The standard list gains Content management and Technical implementation in that group, and
--    four neighboring descriptions (Content writing, Website build, On-page optimization,
--    Technical SEO) now point at them. create_workspace inserts the new list.
-- 3. Existing workspaces on the search and content list (an active standard task named Content
--    writing, and no active task named Content management or Technical implementation) get the
--    group, the two tasks on every client work project, and the new descriptions. A description
--    an owner has edited is left as it is. Workspaces on another list are not changed.

create or replace function app.standard_group_order(p_name text) returns int
  language sql immutable set search_path = ''
as $$
  select coalesce(array_position(array['Plan', 'Create', 'Optimize', 'Implement', 'Measure', 'Run the account', 'Internal', 'Time off'], p_name), 0)
$$;

-- Adds the eight standard groups to a workspace.
create or replace function app.add_standard_task_groups(p_ws uuid) returns void
  language sql volatile security definer set search_path = ''
as $$
  insert into public.task_groups (workspace_id, name, kind, sort_order)
  select p_ws, s.name, app.task_group_kind_of(s.name), s.ord
  from unnest(array['Plan', 'Create', 'Optimize', 'Implement', 'Measure', 'Run the account', 'Internal', 'Time off'])
    with ordinality as s(name, ord)
  on conflict do nothing
$$;

----------------------------------------------------------------------------------------------
-- Existing workspaces on the search and content list
----------------------------------------------------------------------------------------------

do $$
declare
  w record;
  v_after int;
  v_group uuid;
begin
  for w in
    select ws.id from public.workspaces ws
    where exists (select 1 from public.tasks t where t.workspace_id = ws.id and t.is_standard and t.archived_at is null
                    and lower(t.name) = 'content writing')
      and not exists (select 1 from public.tasks t where t.workspace_id = ws.id and t.archived_at is null
                        and lower(t.name) in ('content management', 'technical implementation'))
  loop
    select g.id into v_group from public.task_groups g where g.workspace_id = w.id and lower(g.name) = 'implement';
    if v_group is null then
      -- After Optimize when the workspace still has it, otherwise after the last client work group.
      select coalesce(
        (select g.sort_order from public.task_groups g where g.workspace_id = w.id and lower(g.name) = 'optimize'),
        (select max(g.sort_order) from public.task_groups g where g.workspace_id = w.id and g.kind = 'client_work'),
        0) into v_after;
      update public.task_groups g set sort_order = g.sort_order + 1 where g.workspace_id = w.id and g.sort_order > v_after;
      insert into public.task_groups (workspace_id, name, kind, sort_order)
      values (w.id, 'Implement', 'client_work', v_after + 1) returning id into v_group;
    elsif (select g.kind from public.task_groups g where g.id = v_group) <> 'client_work' then
      continue;
    end if;

    insert into public.tasks (workspace_id, name, description, group_id, sort_order, billable_default, add_to_new_projects, is_standard)
    values
      (w.id, 'Content management', 'Putting approved content live: CMS uploads and updates, YouTube titles and descriptions, and social posts. Use Content writing for drafting and editing the copy.', v_group, 1, true, false, true),
      (w.id, 'Technical implementation', 'Making approved technical fixes on the website: redirects, structured data, robots rules and page speed changes. Use Technical SEO for finding and specifying the fixes.', v_group, 2, true, false, true);

    update public.tasks t set description = n.new_description
    from (values
      ('Content writing', 'Drafting, editing and publishing pages, posts and other copy. Use On-page optimization for titles, meta descriptions and links on existing pages.', 'Drafting and editing pages, posts and other copy. Use Content management for publishing approved copy.'),
      ('Website build', 'Designing, building, testing and launching website pages and features. Use Technical SEO for crawl, indexing and speed fixes.', 'Designing, building, testing and launching website pages and features. Use Technical implementation for crawl, indexing and speed fixes.'),
      ('On-page optimization', 'Titles, meta descriptions, headings, internal links and image alt text on existing pages. Use Content writing for new or rewritten copy.', 'Writing titles, meta descriptions, headings, internal links and image alt text for existing pages. Use Content management for putting approved changes live.'),
      ('Technical SEO', 'Crawling, indexing, redirects, page speed, structured data and Search Console errors. Use Website build for new pages or features.', 'Finding and specifying fixes for crawling, indexing, redirects, page speed, structured data and Search Console errors. Use Technical implementation for making approved fixes.')
    ) as n(name, old_description, new_description)
    where t.workspace_id = w.id and t.is_standard and t.name = n.name and t.description = n.old_description;

    -- Links the two tasks to every active client work project. Other links are standard already
    -- or are removed, as on the Tasks screen's "apply the standard list".
    insert into public.project_tasks (project_id, task_id, workspace_id, billable)
    select x.project_id, x.task_id, w.id, x.billable
    from app.standard_target(w.id, null) x
    join public.tasks t on t.id = x.task_id and t.group_id = v_group
    on conflict (project_id, task_id) do nothing;
  end loop;
end
$$;

----------------------------------------------------------------------------------------------
-- New workspaces start with the new list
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
    ('Content writing', 'Drafting and editing pages, posts and other copy. Use Content management for publishing approved copy.', 'Create', 1, true),
    ('Website build', 'Designing, building, testing and launching website pages and features. Use Technical implementation for crawl, indexing and speed fixes.', 'Create', 2, true),
    ('On-page optimization', 'Writing titles, meta descriptions, headings, internal links and image alt text for existing pages. Use Content management for putting approved changes live.', 'Optimize', 1, true),
    ('Technical SEO', 'Finding and specifying fixes for crawling, indexing, redirects, page speed, structured data and Search Console errors. Use Technical implementation for making approved fixes.', 'Optimize', 2, true),
    ('Local listings', 'Google Business Profile posts and edits, listing tools and reviews for each location. Use Content writing for location pages on the website.', 'Optimize', 3, true),
    ('Content management', 'Putting approved content live: CMS uploads and updates, YouTube titles and descriptions, and social posts. Use Content writing for drafting and editing the copy.', 'Implement', 1, true),
    ('Technical implementation', 'Making approved technical fixes on the website: redirects, structured data, robots rules and page speed changes. Use Technical SEO for finding and specifying the fixes.', 'Implement', 2, true),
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
