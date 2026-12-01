# Asana

The tracker reads Asana and writes nothing to it. A workspace connects one Asana workspace; projects link to Asana projects; people attach Asana tasks to entries; the project page shows hours by Asana task against their estimates; Reports, Forecast plans the next 8 weeks from open Asana tasks.

## What the operator sets

- `CALENDAR_TOKEN_KEY`: 32 random bytes, base64 (`openssl rand -base64 32`). It encrypts the stored Asana token (AES-256-GCM, with the workspace id as additional data), the same key and helper as Google Calendar tokens. Without it, Settings, Asana says what to set. Changing it makes stored tokens unreadable; owners connect again.
- `CRON_SECRET`: the daily Asana read (`GET /api/cron/asana`, in `vercel.json`) refuses requests without it, like the notices job.

Nothing else is needed for personal access tokens.

## What the owner does

1. In Asana, open My settings, Apps, Developer apps, and create a personal access token. A service account's token (Asana Enterprise) also works and does not depend on one person's access. The token reads what its user can read.
2. In the tracker, open Settings, Asana. Paste the token and press Connect. The tracker checks it with Asana (`GET /users/me`) and stores it encrypted. When the token reaches several Asana workspaces, choose one.
3. Optional: choose the number field that stores estimates. A duration field, such as Asana's Estimated time, is read as minutes; any other number field as hours.
4. Open Link projects. Each project without a link shows a suggested Asana project (its name contains the client's name, the project's name, or both). Confirm the suggestions one row at a time, or Confirm all suggestions, and pick another Asana project where the suggestion is wrong. A project can link several Asana projects. Linking is for owners and admins only; a manager sees the links of projects they manage and picks tasks from them.

## How tasks are read

The tracker keeps a cache of each linked Asana project's open tasks and the tasks completed in the last 180 days (the forecast's history). A project is read again when someone opens the task picker and its cache is older than 5 minutes, by the daily job, and by the refresh button in Settings. The first read of a project, and one read a day, list all of its tasks; reads in between ask only for tasks changed since the last read (`modified_since`). Projects are read one after another. On a 429 the client waits the `Retry-After` seconds Asana sends and tries again, up to 5 times. Asana's limits are 150 requests a minute per token on free domains and 1,500 on paid ones (developers.asana.com, Rate limits, checked 2026-12-01). The client calls only `https://app.asana.com/api/1.0/`, the base URL in Asana's API reference.

Who reads cached tasks: owners and admins all; a manager or member only the tasks of Asana projects linked to a tracker project they manage or can log to. Removing the last link to an Asana project deletes its cached tasks.

## Disconnecting

Settings, Asana, Disconnect, after typing the Asana workspace name. It deletes the token, the cached tasks and all links. Entries keep the Asana task names stored on them.

## Development

`pnpm fake-asana` runs a fake Asana API on http://localhost:4798 with pagination, 429 responses, sections, assignees and two number fields. Set `ASANA_API_BASE_URL=http://localhost:4798/api/1.0/` in `.env.local` and connect with the token `fake-asana-token`. `FAKE_ASANA_PROJECTS` (names separated by `|`) sets its Asana project names and `FAKE_ASANA_EMAILS` (comma separated) its assignee emails. A production build refuses a custom base URL unless `ASANA_API_ALLOW_CUSTOM=1`. Do not paste a real Asana token into a tracker that points at the fake.

## Follow-ups not built

OAuth. An operator would register an app in the Asana developer console with the redirect URL `<APP_URL>/api/asana/callback` and the scopes `users:read`, `workspaces:read`, `projects:read`, `tasks:read`, `custom_fields:read` (fine-grained scopes; `write` does not include `read`), and set `ASANA_OAUTH_CLIENT_ID` and `ASANA_OAUTH_CLIENT_SECRET`. The flow is the calendar's: authorization code with PKCE (S256) at `https://app.asana.com/-/oauth_authorize`, token exchange at `https://app.asana.com/-/oauth_token`, access tokens that expire after one hour, and a stored refresh token encrypted like the personal access token.

Writing time back to Asana. Asana has time tracking entries on tasks (`POST /tasks/{task_gid}/time_tracking_entries`, with `duration_minutes` and `entered_on`, on paid plans), or a comment (`POST /tasks/{task_gid}/stories`). Either needs a token with write scope (`time_tracking_entries:write` or `stories:write`), a stored Asana id per entry so an edit or delete updates the same record, a retry queue for failures and the rate limit, and a decision on whose Asana identity writes (a service account, or each person's own OAuth connection so the entry is theirs).

Webhooks. `POST /webhooks` on each linked project would replace polling, but needs a public HTTPS endpoint with the handshake (`X-Hook-Secret`) and signature check, and Asana still recommends a periodic full read.
