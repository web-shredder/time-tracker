-- Google Calendar suggestions: a person connects their own Google Calendar, the app caches their
-- events, suggests entries for events nothing is logged for, and remembers which project and task
-- an event name or recurring series was logged to.
--
-- Calendar data is personal. Each table below is readable only by the person it belongs to (their
-- own active membership, app.is_own_member): owners, admins and managers of the same workspace
-- read nothing of it, and nobody in another workspace does.
--
-- calendar_connections: one row per membership. The Google tokens are encrypted by the app
-- (AES-256-GCM, CALENDAR_TOKEN_KEY) before they are stored, and the role authenticated has no
-- privilege on the token columns at all: the person reads their own status columns, and only
-- server code with the secret key reads or writes tokens.
--
-- calendar_events: the cached events. Written by server code (the secret key) after it reads
-- Google with the person's tokens; the person reads their own rows and may set dismissed_at.
--
-- calendar_rules: remembered assignments ("title" = the normalized event title, "recurring" = the
-- Google series id) and hidden names. A rule whose project is archived or no longer open to the
-- person is ignored by the app, not deleted.
--
-- time_entries gains the link to the event it was logged from, so a logged event is not
-- suggested again and a moved event can offer to update its entry.

create table public.calendar_connections (
  member_id uuid primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  google_email text check (google_email is null or length(google_email) <= 320),
  refresh_token_ciphertext text not null,
  access_token_ciphertext text,
  access_token_expires_at timestamptz,
  scopes text[] not null default '{}',
  -- Google calendar ids to read; "primary" is the person's main calendar.
  calendar_ids jsonb not null default '["primary"]'
    check (jsonb_typeof(calendar_ids) = 'array' and jsonb_array_length(calendar_ids) between 1 and 20),
  -- Per calendar, the ranges read and when (src/server/calendar/sync.ts).
  sync_state jsonb not null default '{}' check (jsonb_typeof(sync_state) = 'object'),
  needs_reconnect boolean not null default false,
  connected_at timestamptz not null default now(),
  last_synced_at timestamptz,
  last_error text check (last_error is null or length(last_error) <= 500),
  foreign key (workspace_id, member_id) references public.members (workspace_id, id) on delete cascade
);

create trigger block_workspace_move before update of workspace_id on public.calendar_connections
  for each row execute function app.block_workspace_move();

alter table public.calendar_connections enable row level security;

revoke all on public.calendar_connections from anon, authenticated;
-- Status columns only. No token column, so "select *" as authenticated is refused.
grant select (member_id, workspace_id, google_email, scopes, calendar_ids, needs_reconnect, connected_at, last_synced_at, last_error)
  on public.calendar_connections to authenticated;
grant all on public.calendar_connections to service_role;

create policy calendar_connections_select on public.calendar_connections
  for select to authenticated using ((select app.is_own_member(member_id)));

create table public.calendar_events (
  member_id uuid not null,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  calendar_id text not null check (length(calendar_id) between 1 and 1024),
  google_event_id text not null check (length(google_event_id) between 1 and 1024),
  ical_uid text,
  recurring_event_id text,
  title text not null check (length(title) <= 500),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  all_day boolean not null default false,
  free boolean not null default false,
  attendee_count int not null default 0,
  attendee_domains text[] not null default '{}',
  organizer_email text,
  response_status text not null default 'accepted' check (response_status in ('accepted', 'tentative', 'needsAction')),
  -- Google's last change to the event.
  updated_at timestamptz,
  fetched_at timestamptz not null default now(),
  -- The person chose "Not work" for this event.
  dismissed_at timestamptz,
  primary key (member_id, calendar_id, google_event_id),
  check (ends_at > starts_at),
  foreign key (workspace_id, member_id) references public.members (workspace_id, id) on delete cascade
);
create index calendar_events_member_start_idx on public.calendar_events (member_id, starts_at);

create trigger block_workspace_move before update of workspace_id on public.calendar_events
  for each row execute function app.block_workspace_move();

alter table public.calendar_events enable row level security;

revoke all on public.calendar_events from anon, authenticated;
grant select on public.calendar_events to authenticated;
grant update (dismissed_at) on public.calendar_events to authenticated;
grant all on public.calendar_events to service_role;

create policy calendar_events_select on public.calendar_events
  for select to authenticated using ((select app.is_own_member(member_id)));
create policy calendar_events_update on public.calendar_events
  for update to authenticated
  using ((select app.is_own_member(member_id)))
  with check ((select app.is_own_member(member_id)));

create table public.calendar_rules (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  match_kind text not null check (match_kind in ('title', 'recurring')),
  match_value text not null check (length(match_value) between 1 and 1024),
  project_id uuid,
  task_id uuid,
  note_template text check (note_template is null or length(note_template) <= 2000),
  -- "Never suggest events named X".
  hidden boolean not null default false,
  uses int not null default 0 check (uses >= 0),
  last_used_at timestamptz,
  created_at timestamptz not null default now(),
  unique (member_id, match_kind, match_value),
  check (hidden or (project_id is not null and task_id is not null)),
  foreign key (workspace_id, member_id) references public.members (workspace_id, id) on delete cascade,
  foreign key (workspace_id, project_id) references public.projects (workspace_id, id) on delete cascade,
  foreign key (workspace_id, task_id) references public.tasks (workspace_id, id) on delete cascade
);

create trigger block_workspace_move before update of workspace_id on public.calendar_rules
  for each row execute function app.block_workspace_move();

alter table public.calendar_rules enable row level security;

revoke all on public.calendar_rules from anon, authenticated;
grant select, insert, update, delete on public.calendar_rules to authenticated;
grant all on public.calendar_rules to service_role;

create policy calendar_rules_select on public.calendar_rules
  for select to authenticated using ((select app.is_own_member(member_id)));
create policy calendar_rules_insert on public.calendar_rules
  for insert to authenticated with check ((select app.is_own_member(member_id)));
create policy calendar_rules_update on public.calendar_rules
  for update to authenticated
  using ((select app.is_own_member(member_id)))
  with check ((select app.is_own_member(member_id)));
create policy calendar_rules_delete on public.calendar_rules
  for delete to authenticated using ((select app.is_own_member(member_id)));

-- The person's calendar settings, beside their other settings.
alter table public.member_prefs
  add column calendar_title_as_note boolean not null default true,
  add column calendar_all_day boolean not null default false,
  add column calendar_free boolean not null default false;

-- The event an entry was logged from, and the event's times when it was logged (or when the
-- person last chose to keep the entry as it is), to notice a moved or lengthened event.
alter table public.time_entries
  add column calendar_id text check (calendar_id is null or length(calendar_id) <= 1024),
  add column calendar_event_id text check (calendar_event_id is null or length(calendar_event_id) <= 1024),
  add column calendar_starts_at timestamptz,
  add column calendar_ends_at timestamptz,
  add constraint time_entries_calendar_link check ((calendar_id is null) = (calendar_event_id is null));

-- One entry per event per person.
create unique index time_entries_calendar_event_idx
  on public.time_entries (member_id, calendar_id, calendar_event_id)
  where calendar_event_id is not null;
