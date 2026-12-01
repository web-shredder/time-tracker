# Architecture

Agency time tracker is one Next.js App Router application backed by one Supabase project. The browser talks to Postgres through Supabase with the signed-in person's session, so row-level security in the database decides what each person reads and writes. Server code uses the secret key only for jobs that act for no single person: the daily notices job, the assistant's usage records, logo storage, the Harvest import and the development scripts. The one exception is the Google Calendar token store, described below, which uses it for the signed-in person's own row only.

## Layout of the code

| Path | Contents |
|---|---|
| `src/app/` | Routes. `/sign-in`, `/auth/callback`, `/start` (create a workspace), `/w/<slug>/...` (the app, with `/w/<slug>/calendar` for a person's Google Calendar settings), `/timer-window/<slug>`, `/api/cron/notices`, `/api/w/<slug>/assistant`, `/api/google/calendar/start` and `/api/google/calendar/callback`. |
| `src/domain/` | Pure TypeScript: durations, dates, report and trend formulas, assistant parsing. No I/O; most unit tests are here. |
| `src/server/` | Server actions and data loading: entries, timer, members, reports, notices, logos, the Harvest import, the assistant. |
| `src/ui/` | Shared components and the design tokens (`tokens.css`). |
| `src/brand/` | The product name, mark, icons and email sender, from environment variables. |
| `supabase/migrations/` | The schema, policies and SQL functions, applied in filename order by `pnpm migrate`. |
| `tests/db/` | Database tests: every migration applied to PGlite (Postgres in WebAssembly) with a small shim for Supabase's `auth` schema and roles (`tests/db/shim.sql`). |
| `scripts/` | Command-line tools: migrations, the Harvest import, a fake Harvest API for tests (`fake-harvest.ts`), the notices job, development users and seed data, the private-data check. |

## Data model

Everything belongs to a workspace (`workspaces`), one per agency. A workspace has a time zone, a week start day and settings for notices, the assistant's spend limit and billable targets.

- `members`: a person in a workspace, with an email, a role, a weekly capacity in minutes and an optional link to a Supabase Auth user (`user_id`). A member row can exist before the person first signs in; it is linked at sign-in by email.
- `workspace_domains`: email domains whose people join the workspace as members when they sign in with Google. An owner or admin can add only the domain of their own confirmed email, and never a public mail domain.
- `clients`: with an optional parent client (one level), a website domain and a logo.
- `projects`: one client each, of type `retainer`, `fixed_fee`, `hourly`, `internal` or `time_off`, with optional budgets in minutes or cents, dates, and `open_to_all`.
- `retainer_terms`: a retainer's monthly hours, fee and rollover rules from a date onward. A change of terms is a new row.
- `tasks`, `task_groups` and `project_tasks`: the standard task list and which tasks each project offers.
- `project_members`, `teams`, `team_members`, `project_teams`: who may log to a project. A team gives each of its people an ordinary project membership and never more access than that.
- `member_rates`, `project_rates`, `project_member_rates`: billable and cost rates over time.
- `time_entries`: minutes on a date for a member, project and task, with a note and a source (manual, timer, calendar, import, assistant). Triggers write the rate that applied on that date into `time_entry_money` (billable) and `time_entry_costs` (cost).
- `timers`: at most one running timer per person.
- `month_locks`: closed months; entries in them cannot be added, changed or deleted.
- `project_contracts`, `notices`, `notice_reads`: contract terms over time and the notices the daily job creates for each recipient.
- `workspace_holidays`, `project_groups`, `member_prefs`, `member_table_prefs`, `audit_log`, `assistant_usage`, `import_runs`.
- `calendar_connections`, `calendar_events`, `calendar_rules`: a person's Google Calendar connection, their cached events and their remembered assignments (see Google Calendar suggestions). `time_entries.calendar_id` and `calendar_event_id` link an entry to the event it was logged from.

## Roles and row-level security

Every table has row-level security. Policies call helper functions in the `app` schema (`app.role_in`, `app.member_in`, `app.manages_project`, `app.can_log_to`), which run as security definer so a policy on `members` can ask about members without recursing.

| Role | Reads | Writes |
|---|---|---|
| owner | everything in the workspace, including cost rates and every cost figure | everything, including cost rates; deletes the workspace; runs the Harvest import |
| admin | everything except cost | workspace settings, people, rates (billable only), clients, projects, contracts, everyone's entries |
| manager | the projects they manage, with billable rates and fees; their own entries elsewhere | entries and contracts on projects they manage; new projects, of which they become a manager |
| member | their own entries and the projects they may log to; no money | their own entries and timer |

Cost data is owner only. Cost rates come from salaries, so migration `0012_cost_owner_only.sql` moved each entry's cost rate into `time_entry_costs`, which only an owner can select, limited `member_rates` rows of kind `cost` to owners, and made every report function return `null` for cost to anyone else. Margins and other figures computed from cost are then `null` too. The tests in `tests/db/cost-owner-only.test.ts` check this for each role.

A workspace always keeps at least one active owner (`0007_last_owner.sql`), and `workspace_id` cannot change on any row (`0008_workspace_id_immutable.sql`).

Sign-in is Google through Supabase Auth. After the code exchange, `public.claim_memberships()` links member rows with the person's confirmed email and adds memberships for matching workspace domains; a person with no workspace goes to `/start`, where `public.create_workspace(name, slug)` makes them the owner of a new one. A password form exists only in development builds with `ALLOW_PASSWORD_SIGN_IN=1`.

## Google Calendar suggestions

A person connects their own Google Calendar; it is separate from sign-in, so signing in never asks for calendar access. `/api/google/calendar/start` (rate-limited per person) sends them to Google with the authorization code flow, PKCE, `access_type=offline`, `include_granted_scopes=true`, their email as `login_hint`, and the scope `calendar.events.readonly` (plus `calendar.calendarlist.readonly` only when they choose other calendars). The `state` is signed with a key derived from `CALENDAR_TOKEN_KEY`, expires in 10 minutes, names their membership, and carries a nonce that must match an encrypted httpOnly cookie set by the start route; `/api/google/calendar/callback` deletes that cookie, so a state works once, in the browser that started the flow, for the member who started it, and redirects only to a path in the app built from the verified workspace slug (`src/server/calendar/state.ts`).

Tokens are encrypted by the app with AES-256-GCM (`src/server/calendar/crypto.ts`), with the member id as additional data. The API role has no privilege on the token columns of `calendar_connections`; the person reads only the status columns of their own row, and the token store (`src/server/calendar/store.ts`) reads and writes tokens with the secret key for the member id from the session. Disconnecting revokes the token at Google, then deletes the row and the cached events; remembered assignments stay.

`src/server/calendar/sync.ts` reads events for the visible week (recurring events expanded, every page) into `calendar_events` when that week was read more than 5 minutes ago, or on the refresh button: the first read lists the week, later reads ask only for events changed since (`updatedMin`). An expired access token is refreshed; a refresh Google refuses (`invalid_grant`) marks the connection for reconnecting. Which events become suggestions is a pure function (`src/domain/gcal/suggest.ts`): cancelled, declined, working location and out of office events are never kept; all-day and free events only when the person includes them; events over 8 hours or across midnight, events linked to an entry, dismissed events, hidden names, and events an entry covers by more than half are left out. Remembered assignments (`calendar_rules`) match a recurring series first, then the normalized title (`src/domain/gcal/title.ts`), and are ignored while their project is archived or closed to the person. Logging writes through the same `writeEntry` as every entry, with source `calendar`, so the month lock, archived projects and task lists apply.

Calendar data is personal: `calendar_connections`, `calendar_events` and `calendar_rules` are readable only by the person they belong to, never by owners, admins or managers (`tests/db/calendar.test.ts`). The assistant's Log agent reads a person's unlogged events only through its `calendar_suggestions` tool, when the person asks; event titles reach the model as data.

## Reports

The report screens (Retainers, Renewals, Time, Capacity, Efficiency, and Trends with Agency, Client and Team health) call SQL functions that are security invoker, so row-level security limits what they sum. The functions return raw sums, with money as cent-minutes (minutes times the hourly rate in cents); the formulas for rollover, projection, status, rates, margin and utilization are pure TypeScript in `src/domain/reports` and `src/domain/trends`, divided and rounded once at the end. The trend functions read the caller's role once and scan entries in security definer helpers that return exactly the rows the policies would, which keeps a two-year range fast.

## The daily notices job

`GET /api/cron/notices` (secured by `CRON_SECRET`) runs `public.run_contract_notices` for each workspace on that workspace's local date. It renews automatic contracts that have passed their end date, creates the notices due that day (notice deadlines, end dates, expiries and renewals, at the milestones set in Settings), adds a `notice_reads` row for each recipient, and emails each new recipient when email is configured. Renewals, notices and emails are each keyed so that a second run on the same day adds nothing, and missed days catch up on the next run. See `docs/runbook.md`.

## The assistant

The assistant panel sends the conversation to `/api/w/<slug>/assistant`, which streams an answer from one of three agents (`src/server/assistant/agents/`):

- Log changes the person's own entries and timer. It proposes the exact changes and writes nothing until the person confirms.
- Ask answers questions about entries, projects, people and reports. It has read-only tools, which run with the person's session, so it can read only what the person can.
- Manage creates and changes clients, projects, retainer terms, contracts, teams and people, also through a proposal the person confirms.

A rule-based router (`src/server/assistant/router.ts`) picks the agent for most messages; the rest go to a small model with a two-way choice, and a failed routing call goes to Ask, which cannot write. Models are called through the Vercel AI Gateway with plain model ids (`src/server/assistant/models.ts`).

Spend controls:

- Each workspace has a monthly limit in cents (`workspaces.assistant_monthly_limit_cents`, $50 by default), set by owners and admins.
- Before any model call, `public.assistant_reserve` takes a per-workspace advisory lock and reserves the most the request can spend, computed from the input size, the step limit and the output cap. When the reservation does not fit under the limit, the request is refused. `public.assistant_settle` replaces the reservation with the real spend when the answer ends, fails or is stopped. A reservation that is not settled within 15 minutes is settled at its reserved amount.
- Each person may send 20 requests a minute, counted in memory on each server instance.
- Conversations are kept only in the browser tab's session storage.

## Branding

`src/brand/config.ts` reads the product name, mark, icons, support address and email sender from environment variables, with defaults: the name "Agency time tracker", the mark and icons in `public/` (trademarks, see TRADEMARKS.md), and no email sender (so no email). The fonts, Inter and Host Grotesk, are loaded through `next/font/google`; both are under the SIL Open Font License.
