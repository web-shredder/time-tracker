-- Technical SEO's description says "page speed" in place of "site speed" (the product says
-- website, never site). create_workspace (0021) is redefined with the new sentence, and the
-- workspaces' stored descriptions that still have the old sentence are updated.

update public.tasks set description = 'Crawling, indexing, redirects, page speed, structured data and Search Console errors. Use Website build for new pages or features.'
where is_standard and description = 'Crawling, indexing, redirects, site speed, structured data and Search Console errors. Use Website build for new pages or features.';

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
  ) as t(name, description, task_group, sort_order, billable);

  return v_ws;
end
$$;
