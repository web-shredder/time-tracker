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
- `projects`: one client each, of type `retainer`, `fixed_fee`, `hourly`, `internal` or `time_off`, with an hours budget (`budget_minutes` and `budget_minutes_source`, set or estimated), a total fee or cap (`budget_cents`, not selectable by the API role since 0051: read it through `public.project_fees`), dates, and `open_to_all`.
- `project_budget_changes`: each change of a project's hours budget, fee or cap and dates, written by trigger, with the person and a note (`public.set_project_budget`). `workspace_rate_settings`: the Standard hourly rate for estimates.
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
- `asana_connections`, `project_asana_links`, `asana_tasks`, `asana_project_syncs`: the workspace's Asana connection, the Asana projects each project reads, and the task cache (see Asana). `time_entries` and `timers` carry `asana_task_gid` and a copy of the task's name.
- `usage_entries`, `usage_entry_costs`, `usage_entry_billable`, `model_prices`, `api_tokens`: AI usage entries beside time entries, their cost (owner only) and billable amount, the price list per model, and workspace API tokens (see AI usage).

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

## Asana

A workspace connects one Asana workspace with a personal access token that an owner or admin pastes in Settings (`src/server/asana/actions.ts`). The token is checked with `GET /users/me`, encrypted with the calendar helper (`src/server/calendar/crypto.ts`, `CALENDAR_TOKEN_KEY`, the workspace id as additional data) and stored in `asana_connections`, which the API role cannot read at all; owners and admins read its status through `public.asana_connection_status`. The client (`src/server/asana/client.ts`) sends only GET requests to `https://app.asana.com/api/1.0/`, follows `next_page.offset`, waits `Retry-After` on 429, and never puts the token in an error. `ASANA_API_BASE_URL` points it at the fake (`scripts/fake-asana.ts`) in development; a production build refuses it without `ASANA_API_ALLOW_CUSTOM=1`.

Owners and admins link projects (`project_asana_links`; a policy and a trigger refuse everyone else). `src/server/asana/sync.ts` refreshes the cache (`asana_tasks`: open tasks and tasks completed in the last 180 days) when the picker opens and the cache is older than 5 minutes, daily (`/api/cron/asana`) and on the refresh button: a complete read once a day, `modified_since` reads in between, one project at a time. A person reads cached tasks only through a link on a project they can log to or manage. Removing the last link to an Asana project deletes its cached tasks. An entry's Asana task is checked against the project's links and its name taken from the cache (`src/server/asana/attach.ts`). Nothing is written to Asana. The forecast (`src/domain/asana/forecast.ts`) is a pure function over the cache, logged minutes per task (`public.asana_task_minutes`) and the capacity code. See docs/setup/ASANA.md.

## AI usage

A usage entry is AI work on a project: a model, tokens in, cached tokens in, tokens out and requests, with the project, task, date, note, optional person, agent name and Asana task a time entry has. Triggers apply the month lock, the archived project rule (also when the date or project changes), the task list and the billable flag (recomputed unless an owner or admin sets it), then write the cost from the price effective on the entry's date into `usage_entry_costs` (owner only) and the billable amount (cost times the workspace's markup, on billable tasks) into `usage_entry_billable` (owner, admin and a managing manager). A price or markup change recomputes the months that are not closed. Reads mirror time entries: owner and admin all, a manager the projects they manage, a member their own. `public.usage_rows` (security invoker) feeds the AI usage list and the reports, with cost null for everyone but an owner.

`POST /api/w/<slug>/usage` (`src/server/usage/api.ts`) takes a workspace API token (`api_tokens`: only a SHA-256 hash is stored and the API role cannot select it; `public.api_token_authenticate`, service role only, accepts a token only while its creator is an active owner or admin, and a trigger revokes a person's tokens when they are archived, removed or demoted). It resolves names (`src/domain/usage/api.ts`) and writes through `public.usage_api_insert`, one savepoint per entry, which returns the existing entry for a repeated `external_id`. 60 requests a minute per token per server instance; batches of up to 500. The assistant records its own usage there only when an owner chooses an internal project for it. See docs/setup/API.md.

## Reports

The report screens (Retainers, Projects, Renewals, Time, Capacity, Efficiency, Forecast, and Trends with Agency, Client and Team health) call SQL functions that are security invoker, so row-level security limits what they sum. The functions return raw sums, with money as cent-minutes (minutes times the hourly rate in cents); the formulas for rollover, projection, status, rates, margin and utilization are pure TypeScript in `src/domain/reports` and `src/domain/trends`, divided and rounded once at the end. The trend functions read the caller's role once and scan entries in security definer helpers that return exactly the rows the policies would, which keeps a two-year range fast.

## Project budgets

`public.report_project_budgets(ws, today)` (security definer, 0049) returns each active fixed fee and hourly project the caller may report on, with minutes, billable money, cost (owner only) and billed amounts by month to today, minutes in the last 28 days and the first and last entry dates; a member gets nothing. The estimate, the rate resolution, the schedule share, the projection, the status and fee per hour are pure functions (`src/domain/projects/budget.ts`, `src/domain/reports/projects.ts`). Fees and rates follow one rule (`src/domain/projects/fees.ts`, `app.can_edit_project`): owner, admin, or a manager-role person who manages the project. Since 0051 the API role cannot select `projects.budget_cents`, and `project_rates` and `project_member_rates` are readable under that rule; `src/server/project-fees.ts` reads fees through `public.project_fees`, falling back to the column before 0051 is applied, so code can be deployed before the migration.

## The daily notices job

`GET /api/cron/notices` (secured by `CRON_SECRET`) runs `public.run_contract_notices` for each workspace on that workspace's local date. It renews automatic contracts that have passed their end date, then runs `public.run_project_budget_notices` (80 and 100 percent of a project's hours budget, 7 days before its end date; emailed only with `workspaces.notice_budget_email`), creates the notices due that day (notice deadlines, end dates, expiries and renewals, at the milestones set in Settings), adds a `notice_reads` row for each recipient, and emails each new recipient when email is configured. Renewals, notices and emails are each keyed so that a second run on the same day adds nothing, and missed days catch up on the next run. See `docs/runbook.md`.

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

## Invoices, estimates and expenses

Three modules per workspace (`workspaces.invoices_enabled`, `estimates_enabled`, `expenses_enabled`, migration 0053), off by default and switched by owners and admins (`app.guard_modules`). With a module off, its routes call `notFound()` (`modulePage` in `src/server/invoicing/context.ts`), its actions and shared functions refuse (`billingContext`), its write policies and functions refuse in the database (`app.require_module`), the daily job `/api/cron/invoices` skips the workspace, and public links show a neutral page. A golden test (`tests/db/invoicing-golden.test.ts`) runs every report function on the same data with and without the invoicing migrations and compares the results.

Money is integer cents; line amounts and totals are computed once in TypeScript (`src/domain/invoices/totals.ts`) and once in SQL (`app.document_totals`), with rounding half away from zero in both. Revenue: a sent invoice's lines for a project and month are summed into `project_billings.invoiced_cents` (`app.sync_invoiced`); `projectMonthFee` and its SQL twin `app.project_month_fee` take the invoiced amount first, then a typed billed amount, then the standing fee or hours at rate. This applies only while Invoices is on: turning it off clears the invoiced amounts and turning it on rebuilds them.

Time entries and expenses on a sent invoice are locked by triggers (`block_billed_entry`, `expense_before`); deleting the invoice or removing the line releases them. Invoices and estimates are read and written by owners and admins (a manager only with the workspace setting); expenses follow the billable rule of 0048. Each send reserves a row through `public.reserve_document_send` (per workspace and per installation limits held in the database, recipients validated in SQL), and automatic sends go only to the addresses an owner or admin chose (0055). PDFs are drawn on request with pdf-lib and stored nowhere (`src/server/documents/pdf.ts`). Receipts live in the private `receipts` bucket, uploaded to one-time signed URLs and read through 5-minute signed URLs. Every write action refuses for the public demo. Setup: docs/setup/INVOICING.md.

## Public demo

A workspace with `workspaces.public_demo` (migration 0057, set only through `public.install_set_public_demo` by an installation administrator, at most one, and only for a workspace whose sign-ins all have example addresses) is open to anyone at `/demo`, read-only. The proxy sets a signed httpOnly cookie (`src/lib/demo/token.ts`) and, for that workspace's own paths, adds a signed request header; with it, `getSession` and `createServerSupabase` act as the demo's sign-in, the workspace's owner, whose Supabase session the server keeps in memory (`src/server/demo/session.ts`). Visitors never hold a Supabase credential. The database refuses every write by that sign-in and every write by any session to a demo workspace in `app.block_pending_deletion`, before the deletion functions' bypass, and refuses spending rows (assistant usage, emails, tokens, connections) in a demo workspace for every caller. Actions that use the secret key or another service refuse first (`src/server/demo/guard.ts`). The sample data is a pure plan from today's date (`src/domain/demo/sample.ts`) written by `pnpm seed-dev --demo` and the daily `/api/cron/demo`. See docs/setup/DEMO.md.

## Branding

`src/brand/config.ts` reads the product name, mark, icons, support address and email sender from environment variables, with defaults: the name "Agency time tracker", the mark and icons in `public/` (trademarks, see TRADEMARKS.md), and no email sender (so no email). The fonts, Inter and Host Grotesk, are loaded through `next/font/google`; both are under the SIL Open Font License.
