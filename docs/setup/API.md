# API: AI usage entries and reads

Agents and scripts record AI usage with one endpoint (POST /usage) and read time, hours, retainers, project budgets, clients, projects and people with seven endpoints under /v1 (the read API below). A usage entry is work an AI model did on a client project: a project, a task, a date, a model and token counts, optionally the person who ran it, an agent name, a note and an Asana task. Usage entries appear beside person hours in the project page, the Time report, Retainers, Efficiency and Trends, and in Time, AI usage.

## Tokens

An owner or admin creates a token in Settings, API tokens, and chooses its scopes. The token is shown once, when it is created; the tracker stores only its SHA-256 hash. The API refuses a token after it is revoked and when the person who created it is archived, removed or no longer an owner or admin; writes are also refused while the workspace is scheduled for deletion (reads keep working). Revoking cannot be undone; create a new token instead.

| Scope | Lets the token |
|---|---|
| `usage:write` | Post AI usage entries. It reads nothing. |
| `reports:read` | Read entries, hours, retainers, project budgets, clients, projects and people, without rates, fees or emails. |
| `rates:read` | Adds billable rates and amounts, retainer fees and fee per hour, and project budget amounts, to the reads. Needs `reports:read`. |
| `people:read` | Adds people's email addresses to the reads, and lets the `person` filter take an email. Needs `reports:read`. |

No scope reads cost, cost rates, margin, calendar data, assistant conversations or API tokens.

Each token may send 60 usage requests and 120 read requests a minute on each server instance. Send batches instead of one request per entry.

## POST /api/w/&lt;workspace-slug&gt;/usage

Headers: `Authorization: Bearer tt_...` and `Content-Type: application/json`. The slug must be the token's workspace.

The body is one entry, an array of entries, or `{"entries": [...]}`, with at most 500 entries and 2 MB.

| Field | Required | Meaning |
|---|---|---|
| `project_id` | one of | The project's id. |
| `client` and `project` | one of | The exact client and project names, compared without case. The project must be active. |
| `task_id` or `task` | yes | A task on the project's task list, by id or exact name. |
| `model` | yes | The model name as your price list writes it, such as `claude-sonnet-5.5`. The cost uses the workspace's price for this model on the entry's date (Settings, AI models). |
| `provider` | no | Such as `anthropic`. |
| `input_tokens` | at least one count | Input tokens billed at the full input price. Count prompt cache writes here. |
| `output_tokens` | at least one count | Output tokens. |
| `cached_input_tokens` | at least one count | Input tokens read from a prompt cache. With providers that include cached tokens in their input count, subtract them from `input_tokens`. |
| `requests` | no | Model requests in the entry, default 1. |
| `date` | no | `YYYY-MM-DD`; default today in the workspace's time zone. A date in a closed month is refused, and so is a date from today on for an archived project. |
| `person_email` | no | The person who ran it, by their email in the workspace. |
| `agent_name` | no | A label for the agent or tool, up to 200 characters. |
| `note` | no | Up to 2,000 characters. |
| `asana_task_gid`, `asana_task_name` | no | The Asana task the work was for. |
| `external_id` | no | Your id for the entry, up to 200 characters. Posting the same `external_id` again changes nothing and returns the existing entry, so a retried request is safe. |

The answer lists one result per entry, in order:

```json
{
  "created": 1,
  "existing": 1,
  "errors": 1,
  "results": [
    { "index": 0, "status": "created", "id": "8f0c..." },
    { "index": 1, "status": "existing", "id": "1b2e..." },
    { "index": 2, "status": "error", "id": null, "error": "Client \"Example Client A\" has no project named \"Website\". Its projects: \"Retainer\"." }
  ]
}
```

Status codes: 201 when at least one entry was created, 200 when all entries already existed, 422 when no entry was saved, 400 for a body that is not usable at all, 401 for a missing, unknown or revoked token or another workspace's slug, 403 without the scope, 409 while the workspace is scheduled for deletion, 413 for a body over 2 MB, 429 over the rate limit (with `Retry-After`).

## Example with curl

```sh
curl -sS https://time.example.com/api/w/example-agency/usage \
  -H "Authorization: Bearer $TRACKER_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "client": "Example Client A",
    "project": "Retainer",
    "task": "Content writing",
    "model": "claude-sonnet-5.5",
    "provider": "anthropic",
    "input_tokens": 182000,
    "output_tokens": 9400,
    "cached_input_tokens": 640000,
    "requests": 14,
    "person_email": "casey@example.com",
    "agent_name": "brief writer",
    "note": "Drafted the December briefs",
    "external_id": "run-2026-12-01-0001"
  }'
```

## Example: post usage after a Claude Agent SDK run

The Claude Agent SDK ends each `query()` call with a `result` message. Its `modelUsage` maps each model to `inputTokens`, `outputTokens`, `cacheReadInputTokens`, `cacheCreationInputTokens` and `costUSD`, and counts subagents too (the result's `usage` field does not). The tracker prices the tokens with the workspace's own price list, so `costUSD` is not sent. This posts one usage entry per model, keyed by the result message's `uuid`, so a retried post creates nothing twice. A call that resumes a session reports the session's earlier spend again; post only calls that do not resume, or post the difference.

```ts
import { query } from "@anthropic-ai/claude-agent-sdk";

const TRACKER = "https://time.example.com/api/w/example-agency/usage";

for await (const message of query({ prompt: "Draft the December briefs" })) {
  if (message.type !== "result") continue;
  const entries = Object.entries(message.modelUsage).map(([model, u]) => ({
    client: "Example Client A",
    project: "Retainer",
    task: "Content writing",
    model,
    provider: "anthropic",
    input_tokens: u.inputTokens + u.cacheCreationInputTokens,
    output_tokens: u.outputTokens,
    cached_input_tokens: u.cacheReadInputTokens,
    agent_name: "brief writer",
    external_id: `${message.uuid}:${model}`,
  }));
  await fetch(TRACKER, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.TRACKER_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ entries }),
  });
}
```

The same body works from any script that knows its token counts, such as a Claude Code `Stop` hook that reads the counts its own run reported. Check the current SDK reference for field names before relying on them; the names above are from the Agent SDK cost tracking guide (checked 2026-12-01).

## The assistant's own usage

The tracker's assistant can record its own usage the same way. An owner chooses one internal project and task in Settings, AI models ("Record the assistant's usage on"); it is off by default. The assistant does not record its usage on the project a person was looking at.

## Read API

`GET /api/w/<workspace-slug>/v1/<resource>` with `Authorization: Bearer tt_...` and a token with `reports:read`. The slug must be the token's workspace.

### How a token reads

A token is a service identity: no person is signed in, so the row-level security that limits a person to their own role's rows does not apply to it. Instead, the server checks the token with `api_token_authenticate`, takes the workspace id from the token (never from the request), and reads only through the `public.api_*` functions of migration 0047. Those functions run with the service role only (people cannot call them), read one workspace, and return fixed columns: they read entries and retainers as an admin sees them and never return a cost rate, cost, margin, calendar data, assistant data or token. The server then removes billable rates, amounts and fees unless the token has `rates:read`, and emails unless it has `people:read`.

The reports' own SQL computes the figures: the read API calls the same functions as the Time and Retainers reports (`app.report_time_entries_as`, `app.report_time_groups_as`, `app.report_retainer_months_as`), and the retainer allotment, rollover, projection and status come from the same TypeScript as the Retainers report.

### Answers

Every list answers with the same shape:

```json
{ "data": [ ... ], "page": 1, "per_page": 100, "total": 240, "next_page": 2 }
```

`next_page` is null on the last page. Send `page` (from 1) and `per_page` (1 to 500, default 100). An error answers `{ "error": "A sentence that says what to change." }` with status 400 (a parameter), 401 (no token, an unknown, revoked or orphaned token, or another workspace's slug), 403 (the token lacks `reports:read`), 404 (an unknown resource), 405 (not GET) or 429 (over the rate limit, with `Retry-After`). An unknown parameter is refused, so a misspelled filter does not return everything.

Dates are `YYYY-MM-DD`; `from` and `to` are both included and may be at most 731 days apart. Hours are decimal hours rounded to 2 places (20 minutes is 0.33); `minutes` is exact. Money is in whole cents.

Filters on time-entries and hours: `client`, `project` and `person` take an id or a name compared without case (several projects can share a name, and all of them match); repeat a filter for several values (`client=A&client=B`). A value that names nothing is refused with 400. `person` also takes an email with `people:read`. `billable` is `true` or `false`.

### GET time-entries

`from`, `to` (required), `client`, `project`, `person`, `billable`, `page`, `per_page`. Newest first.

| Field | Meaning |
|---|---|
| `id`, `date` | The entry and its date. |
| `client_id`, `client`, `project_id`, `project` | The client and project. |
| `task_id`, `task`, `task_group` | The task and its task group (null without one). |
| `person_id`, `person` | The person's id and name. A person without a name shows their email with `people:read`, else "Unnamed person". |
| `hours`, `minutes` | The duration. |
| `billable`, `note`, `source` | Billable flag, note, and how it was logged: manual, timer, calendar, import or assistant. |
| `asana_task_gid`, `asana_task` | The attached Asana task, or null. |
| `billable_rate_cents`, `billable_amount_cents` | With `rates:read` only: the billable rate on the entry's date and minutes x rate / 60. |

### GET hours

`from`, `to`, `group` (required: `client`, `project`, `person` or `task`), `then` (optional second grouping), the same filters, `page`, `per_page`. Each row has `<group>_id` and `<group>` (and `<then>_id` and `<then>`), `hours`, `billable_hours`, `minutes`, `billable_minutes`, `entries`, and with `rates:read` `billable_amount_cents`. The answer adds `totals` over all rows: `hours`, `billable_hours`, `minutes`, `billable_minutes`, `entries`.

### GET retainers

`month` (required, `YYYY-MM`), `page`, `per_page`. One row per retainer that runs in the month, as the Retainers report shows it, sorted over first: `client_id`, `client`, `project_id`, `project`, `month`, `allotted_hours` (base plus rollover), `base_hours`, `carried_in_hours`, `rollover_months`, `hours_used`, `billable_hours_used`, `projected_hours` (null for a future month), `status` (`over`, `projected_over`, `under`, `on_track` or `no_hours`). With `rates:read`: `fee_cents` (the billed amount for the month, else the standing fee), `fee_source` (`billed`, `standing` or `none`) and `fee_per_hour_cents` (fee x 60 / minutes used). Cost and margin are never returned.

### GET projects-budget

`page`, `per_page`. One row per active fixed-fee and hourly project, as the Projects report shows it, sorted with the projects that need a decision first: `project_id`, `project`, `client_id`, `client`, `type` (`fixed_fee` or `hourly`), `status` (`over`, `projected_over`, `past_end`, `no_budget`, `on_track` or `not_started`) and `status_label`, `hours_used` and `billable_hours` (to today, not for a month), `budget_hours` (null without an hours budget), `budget_source` (`set` by a person, or `estimated` from the fee), `remaining_hours` (negative when over), `budget_used_share` and `schedule_elapsed_share` (0 to 1; the schedule counts working days without the workspace's holidays), `projected_hours_at_end` and `projection_method` (`pace` of the last four weeks, `run_rate`, or `ended`), `starts_on`, `ends_on`, `first_entry_on`, `last_entry_on`. The answer adds `today`. With `rates:read`: `fee_cents` and `fee_kind` (`total_fee` for a fixed-fee project, `cap` for an hourly one), `fee_to_date_cents` and `fee_to_date_source` (`total_fee`, `billed`, `rate` or `mixed`) and `fee_per_hour_cents` (fee to date x 60 / minutes used). Cost and margin are never returned. Read through `public.api_project_budgets` and `public.api_workspace_holidays` (migration 0050).

### GET clients, projects, people

`page`, `per_page`.

- clients: `id`, `name`, `parent_id`, `parent`, `active`.
- projects: `id`, `name`, `client_id`, `client`, `type`, `starts_on`, `ends_on`, `budget_hours`, `archived`; `budget_amount_cents` with `rates:read`.
- people: `id`, `name`, `role`, `weekly_hours`, `tracks_time`, `archived`; `email` with `people:read`. Removed people are not listed; their entries show "Removed person". No rates.

### Examples with curl

```sh
BASE=https://time.example.com/api/w/example-agency/v1
AUTH="Authorization: Bearer $TRACKER_TOKEN"

# November's entries for one client, 500 at a time
curl -sS "$BASE/time-entries?from=2026-11-01&to=2026-11-30&client=Example%20Client%20A&per_page=500" -H "$AUTH"

# The next page
curl -sS "$BASE/time-entries?from=2026-11-01&to=2026-11-30&client=Example%20Client%20A&per_page=500&page=2" -H "$AUTH"

# Hours by person, then by client
curl -sS "$BASE/hours?from=2026-11-01&to=2026-11-30&group=person&then=client" -H "$AUTH"

# Billable hours by project
curl -sS "$BASE/hours?from=2026-11-01&to=2026-11-30&group=project&billable=true" -H "$AUTH"

# Retainers in November (fees need rates:read)
curl -sS "$BASE/retainers?month=2026-11" -H "$AUTH"

# Fixed-fee and hourly projects against their hours budgets (fees need rates:read)
curl -sS "$BASE/projects-budget" -H "$AUTH"

# Clients, projects and people
curl -sS "$BASE/clients" -H "$AUTH"
curl -sS "$BASE/projects?per_page=500" -H "$AUTH"
curl -sS "$BASE/people" -H "$AUTH"
```

An entry with `reports:read` and `rates:read`:

```json
{
  "id": "6d1c...",
  "date": "2026-11-03",
  "client_id": "a3f0...",
  "client": "Example Client A",
  "project_id": "51b2...",
  "project": "Retainer",
  "task_id": "9e47...",
  "task": "Content writing",
  "task_group": "Create",
  "person_id": "0c88...",
  "person": "Casey Example",
  "hours": 1.5,
  "minutes": 90,
  "billable": true,
  "note": "December briefs",
  "source": "timer",
  "asana_task_gid": "1201234567890",
  "asana_task": "Write the December briefs",
  "billable_rate_cents": 15000,
  "billable_amount_cents": 22500
}
```

An MCP server for these reads is not included: the endpoints are plain GET requests that an agent can call with any HTTP tool.
