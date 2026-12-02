# Harvest-compatible API

The time tracker serves Harvest API v2's paths, methods, query parameters, request bodies and response objects under `/api/v2`. A Harvest API v2 client works against it after three changes: the base URL, the token and the account id.

| Harvest | This API |
|---|---|
| `https://api.harvestapp.com/v2` | `https://<your host>/api/v2` |
| Personal access token | A workspace API token from Settings, API tokens |
| Account id from Harvest | The account id shown in Settings, API tokens (the workspace slug works too) |

```sh
curl "https://time-tracker.example.com/api/v2/time_entries?from=2026-03-01&to=2026-03-31" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Harvest-Account-Id: $ACCOUNT_ID" \
  -H "User-Agent: MyApp (admin@example.com)"
```

## Files

| Path | Contents |
|---|---|
| `docs/api/COMPATIBILITY.md` | Each Harvest endpoint with Supported, Supported with differences or Not supported, and why. Generated. |
| `docs/api/openapi.json` | The OpenAPI 3.1 document. Generated; the running app serves the same document with its own host at `/api/v2/openapi.json`. |
| `src/domain/harvest-api/routes.ts` | The route table: the one source for the router, the OpenAPI document, the compatibility matrix and the docs pages under `/docs/api` (served by `src/app/docs`, written in `src/app/help/api`). |
| `src/domain/harvest-api/fields.ts` | Each object's fields, types and where this app's value comes from. |
| `src/domain/harvest-api/serialize.ts` | Database rows as Harvest objects. |
| `src/server/harvest-api/` | Admission (credentials, rate limits, scopes), the session the API acts in, and the handlers. |
| `supabase/migrations/0052_harvest_api.sql` | Account ids, integer ids, tokens for each role and the `hv_*` reads. |

After changing a route or a field, run `pnpm harvest-api:docs` to write the two generated files. `src/domain/harvest-api/docs.test.ts` fails while they differ from the route table.

## Request steps

1. The route table names the endpoint. An unknown path is a 404; a known path with another method is a 405 with `Allow`.
2. Credentials are read as Harvest reads them: a `User-Agent` (400 without one), `Authorization: Bearer <token>`, and `Harvest-Account-Id` or the `account_id` query parameter. A token in the `access_token` query parameter is refused (401) unless an owner or admin turns on "Accept API tokens in the URL (for older Harvest integrations)", and then only for GET requests.
3. Rate limits per token, in memory on each server instance: 100 requests in 15 seconds, and 100 in 15 minutes for `/reports`. Over a limit: 429 with `Retry-After` in seconds.
4. `public.api_token_identity` (service role only) returns the token's workspace, scopes and person. An unknown or revoked token, or an account id of another workspace, gets the same 401.
5. The route's scope must be on the token.
6. The handler runs as the token's person. The server keeps a Supabase session for that person (a one-time sign-in link exchanged on the server, no email; stored encrypted in `api_token_sessions`, service role only), and `src/lib/api-caller` makes `createServerSupabase` and `getSession` return that session while the handler runs. Reads go through the `public.hv_*` functions, which are security invoker, and writes through the app's own server functions (`saveEntry`, `startTimer`, `stopTimer`, `createProject` and the others), so row-level security, the month lock, the billable rule, the task list and the notes rule apply exactly as in the app. Each write adds an `audit_log` row with the token id.

## Ids

Harvest ids are integers. `api_ids` stores one integer per record and kind (user, client, project, task, time entry, task assignment, user assignment, role, billable rate) in each workspace. Triggers write it when a record is inserted and remove it when the record is deleted. A record imported from Harvest keeps its Harvest id when that integer is free in the workspace; other records get the next integer above the highest one of their kind. A running timer has a time entry id, and the entry its stop writes keeps that id. A person reads an `api_ids` row only while they can read the record it names, so an integer from another workspace, or of a record the person cannot read, is a 404.

## Access

A token acts as the person who created it, with that person's role at the time of each request. A person of any role can create tokens for themselves. The database refuses a token with a scope the creator's role may not use.

| Scope | Allows | Roles |
|---|---|---|
| `reports:read` | GET endpoints | each role |
| `rates:read` | adds billable rates, fees and amounts where the role sees them in the app | each role |
| `people:read` | adds other people's emails, for an owner or admin | each role |
| `time:write` | time entries and timers | each role |
| `projects:write` | projects, tasks, user and task assignments | owner, admin, manager |
| `clients:write` | clients | owner, admin, manager |
| `people:write` | people, billable rates, roles | owner, admin |
| `usage:write` | AI usage on `/api/w/<slug>/usage` | owner, admin |

Cost rates and figures derived from cost are null for each role and scope, and cost rate lists are empty. Billable rates and fees reach an owner, an admin, or a manager-role person on a project they manage, and only with `rates:read`.

The older endpoints under `/api/w/<slug>/v1` and `/api/w/<slug>/usage` (docs/setup/API.md) are unchanged and accept tokens of owners and admins only.

## Tests

- `tests/db/harvest-api.test.ts`: ids, account ids, token rules per role, revocation, the session store, the reads per role, each time entry filter, cost and rate visibility, reports.
- `src/domain/harvest-api/contract.test.ts`: each object against Harvest's field set and types (fixtures in `harvest-shapes.fixture.ts`, invented data), cost, rates and emails by role and scope, pagination, parameters.
- `src/server/harvest-api/admit.test.ts`: credentials, URL tokens, account ids, scopes, rate limits, bounded bodies.
- `src/domain/harvest-api/docs.test.ts`: the route table, the handlers and the generated documents agree.
- `src/app/help/api/api-docs.test.tsx`: the docs pages cover each route and follow the help wording rules.
