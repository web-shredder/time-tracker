# Import from Harvest

An owner moves a Harvest account into a workspace from Settings > Import from Harvest, in five steps on one page. Database: migrations `0034_import_runs.sql` and `0041_guided_import.sql`. Code: `src/server/harvest/`, `src/server/harvest-import.ts`, `src/app/w/[slug]/settings/import/`. Tests: `tests/db/import.test.ts`, `tests/db/guided-import.test.ts`, `tests/e2e/import.spec.ts`.

## What the owner does

1. **Connect.** Paste the Harvest account ID and a personal access token from https://id.getharvest.com/developers ("Create new personal access token"). "Check connection" reads Harvest's `users/me` and `company` and shows the company and the token's person. Spaces, quotes and a "Bearer " prefix are removed. A token from someone who is not a Harvest administrator is refused before anything runs, with what it would miss: other people, their rates and everyone else's time (Harvest shows those to administrators only).
2. **Preview.** Choose whether to import archived clients and projects, the earliest date to import (default all time), and whether new people are added as invited members (they sign in with Google using the email Harvest has) or as archived people who keep their entries and cannot sign in. The preview reads the whole account and the workspace, writes nothing, and shows clients, projects by type, tasks, people (matched by email, added, inactive), entries with their date range and hours, hours per year, and warnings: entries over 24 hours, zero-hour entries, running timers, entries in closed months, retainers whose history uses today's budget, billable entries without a rate.
3. **Import.** One click. Progress shows per step and survives a reload (it is read from the run's row in `import_runs`). When it finishes, the screen compares Harvest with the workspace per year, all time and billable, and explains each difference: rounding to whole minutes, or the entries skipped and why.
4. **Map tasks.** Each imported Harvest task, per kind of project it is used on, gets a suggested standard task (`src/domain/tasks/suggest.ts`: same name, a phrase from the concepts table, a similar name or description, otherwise the broadest task, marked for review). The owner can change it or keep the task in a group. "Apply task mapping" moves entries, keeps each entry's old task as its original task, makes project task lists the standard list for their kind, and archives merged tasks. Hours, billable flags and stored rates do not change; the database compares them before and after. "Undo task mapping" restores the previous state exactly until the owner chooses "Keep this mapping". Before mapping, the owner can choose the standard list that fits the agency ("Search and content" or "Paid media", `src/domain/tasks/templates.ts`). Skipping the step is fine: the Tasks screen links back here while imported tasks are not mapped.
5. **Next steps.** Invite people, enter retainer fees and contract dates (Harvest has no monthly fees), add client websites for logos, review roles. "Open Retainer terms" opens Reports > Retainers > Retainer terms (`src/app/w/[slug]/reports/retainers/terms/`, `src/server/retainer-terms.ts`): one row per active retainer with its monthly hours, monthly fee and start month, edited in place, so the fees of many retainers go in at once. A row edits the retainer's latest terms row, or adds the first one. Owner and admin edit every row; a manager edits the retainers they manage. The Billing grid's "Use standing fee" button copies the standing fee into one month's billed amount; it does not set the standing fee.

That is two pastes and four clicks for a full import (Check connection, Preview import, Start import, Apply task mapping), plus the mapping choices the owner wants to change.

Running the import again later updates the same records in place and adds new ones; the page shows the last import's date and counts.

## Safeguards

- **Owner only.** Each of the seven server actions checks the caller's role on the server. The mapping and template functions check it again in the database.
- **The token is not stored.** The browser sends it with each request, the server uses it for that request, and error messages have it removed. A reload asks for it again.
- **All or nothing.** The import reads Harvest first, then writes in one transaction on a session-mode connection (port 5432, or `IMPORT_DATABASE_URL`). If anything fails, or the server request ends, Postgres rolls the transaction back and the workspace is unchanged. The failure message names the step and what to do.
- **One import at a time per workspace.** A unique index on running `import_runs` rows and a transaction-level advisory lock both refuse a second import. A running row that has not been updated for 6 minutes is marked failed and no longer blocks a new import.
- **Not on a workspace scheduled for deletion.** The import, the mapping and the template swap refuse it.
- **Cost rates stay owner only** (migration 0012); a test checks that an admin reads none after an import.
- Nothing from Harvest is rendered as HTML.

## Size limit

The import screen's request may run for 300 seconds (`maxDuration` on the page). The import plans to finish within 255 seconds: it estimates the write at 10 seconds plus 500 entries per second and refuses before writing when reading Harvest plus writing would not fit. Measured on 2026-12-01 from a development server to a hosted Supabase database: 20,000 entries written and compared in 33.6 seconds (595 per second). With a Harvest read of about one minute, the screen takes accounts up to roughly 90,000 time entries in one import. A larger account imports with the command line, which has no time limit, or from the screen with a later earliest date.

## Command line

With `HARVEST_ACCOUNT_ID`, `HARVEST_TOKEN` and `DATABASE_URL` in `.env.local`:

```sh
pnpm harvest:import --workspace <slug> --dry-run --reconcile
pnpm harvest:import --workspace <slug>
pnpm harvest:reconcile --workspace <slug>
```

## Fake Harvest API for development and tests

`pnpm fake-harvest` serves the Harvest API v2 endpoints the import reads on http://localhost:4799/v2/, with pagination and 429 responses with Retry-After. Tokens: `fake-admin-small` (about 1,200 entries), `fake-admin-large` (20,000 entries), `fake-member` (not an administrator), `fake-failing` (an import that fails after it starts writing). Any numeric account ID works. Point a development server at it with `HARVEST_API_BASE_URL=http://localhost:4799/v2/`; a production build refuses that variable unless `HARVEST_API_ALLOW_CUSTOM=1`.

The end-to-end test runs the guided flow against it, in a throwaway workspace the E2E user owns:

```sh
IMPORT_E2E_SLUG=import-test-small pnpm exec playwright test tests/e2e/import.spec.ts
```
