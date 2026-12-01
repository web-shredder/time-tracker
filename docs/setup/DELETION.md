# Deletion, data export and installation administrators

Self-serve deletion of a workspace, a person in a workspace and an account; the data export; and the Installation page that limits workspace creation. Database: migration `0040_self_serve_deletion.sql`. Tests: `tests/db/deletion.test.ts`, `tests/db/export.test.ts`, `src/server/deletion/run.test.ts`.

## Setup

| Variable | Where | Purpose |
|---|---|---|
| `CRON_SECRET` | already set for the notices job | Also secures `/api/cron/deletions`. |
| `INSTALL_ADMIN_EMAILS` | server only, comma separated | Installation administrators. The server copies the list into `app.install_admins` (service role) each time the Installation page opens. |

`vercel.json` runs `/api/cron/deletions` daily at 11:30 UTC, 30 minutes after the notices job. To run it by hand:

```sh
curl -H "Authorization: Bearer $CRON_SECRET" https://<your-domain>/api/cron/deletions
```

The response is `{ ok, done, failed }`; failures are logged with the database function's message, never a workspace or person name.

## Workspace deletion

1. An owner opens Settings, "Delete workspace". The dialog shows real counts from `workspace_deletion_summary` (people, clients, projects, entries, hours, entry dates, logo files), a link to the data export, and asks for the workspace name.
2. `request_workspace_deletion` checks the owner role, the typed name and a sign-in less than 15 minutes old, then sets `deletion_requested_at`, `deletion_requested_by` and `deletion_due_at` (now plus 7 days, `app.deletion_grace()`).
3. From that moment the trigger `block_pending_deletion`, on every table with `workspace_id` and on `workspaces`, refuses inserts, updates and deletes made with a person's session (any statement where `auth.uid()` is set, including inside security definer functions). Sign-in keeps working: `public.claim_memberships` sets the bypass for its own transaction. Server jobs with the secret key are not refused. Every screen shows a banner with the date and who scheduled it.
4. The deletion columns themselves change only inside the deletion functions (trigger `guard_deletion_columns`), so nobody can schedule, clear or backdate a deletion with a direct update.
5. Any owner cancels with `cancel_workspace_deletion`. "Delete now" (after scheduling, with the name typed again and a recent sign-in) runs `check_workspace_delete_now` with the owner's session, then the same steps as the job.
6. The job, for each workspace past its date: revokes each member's Google Calendar token at Google (`revokeToken` and `loadConnection` from `src/server/calendar`), removes every object under `<workspace id>/` in the `logos` bucket, then calls `execute_workspace_deletion`. That function writes the `app.deletion_log` row, deletes entries (closed months included), month locks and team access explicitly, then deletes the workspace row; every other table goes by `on delete cascade`. Running it again for the same id changes nothing.

No new cascade was needed: every table with `workspace_id` already references `workspaces` with `on delete cascade`, and the tables without one (`project_tasks`, `project_members`, `member_rates`, `timers`, `team_members` and the rest) cascade through their parents. The explicit deletes exist so that the triggers (team access sync, rate recalculation, the month lock and the reopen audit row) do not write a row for a parent that the same statement deletes.

### How completeness is proven

`tests/db/deletion.test.ts` reads the catalog for every base table in `public` and `app` with a `workspace_id` column. The list must equal a literal list in the test, every table must hold at least one row of the workspace before the deletion, and none after. A new table with `workspace_id` therefore fails the suite until the test seeds it and the deletion empties it. A second test checks that each such table has the read-only trigger.

## Removing a person and leaving

Owners and admins remove people from Team (Edit, "Remove person"); anyone leaves from the account menu ("Leave workspace"). `remove_member(ws, member, mode, confirm_name)`:

- `keep` (default): the member row becomes "Removed person" with the email `removed-<member id>@removed.invalid`, no photo, no login link, no Harvest id, archived. Deleted: preferences, column widths, timer, calendar connection (token revoked first), cached calendar events, calendar rules, notice read states, rates (billable and cost), project and team assignments, task standardization timer copies; assistant usage rows keep their counts and lose the member link; audit details holding the account id or address lose those keys. Entries stay, each with its stored billable and cost rate (with `app.importing` set, the rate triggers do not recalculate them).
- `delete`: owner only, the person's name typed, refused while any of their entries is in a closed month. Also deletes their entries and money rows.
- An admin cannot remove an owner; the last active owner who can sign in cannot be removed or leave ("Make someone else an owner first.").
- When one of the workspace's automatic-joining domains matches the removed address, a salted hash of the address is kept on the row so signing in again does not add the person back.

The tests search every text, uuid and json column of every table for the removed person's account id and address and expect no match.

## Account deletion

Account menu, "Delete account". The dialog lists each workspace and what happens there (from `account_deletion_plan`):

- the person is its only active member: the workspace is scheduled for deletion with the account;
- the person is its only owner who can sign in and others remain: blocked, with links to Team and Settings;
- otherwise: removed with entries kept.

`request_account_deletion('delete my account')` needs a recent sign-in, schedules the account and those workspaces for 7 days and the server signs the person out everywhere. Signing in again leads to `/account`, which offers "Cancel deletion" and "Delete now". At the due date the job revokes the person's calendar tokens, removes the files of the workspaces deleted with the account, runs `execute_account_deletion` (removes every membership, and invitations to the address when the address is confirmed; removes the address from the installation lists) and deletes the auth user with the admin API, which ends every session.

## Recent sign-in

The deletion functions read the `amr` claim of the caller's access token: Supabase Auth writes the time of the sign-in there, and refreshing the token keeps it. Older than 15 minutes, the function refuses with the hint `reauth`, and the dialog shows "Sign in again", which posts to `/auth/reauth` (ends this session, returns through sign-in to the dialog). The check runs in the database, so calling the functions directly does not skip it.

## Deletion log

`app.deletion_log (id, kind, workspace_slug_hash, counts, requested_at, executed_at)`: one row per workspace, person or account deletion. `workspace_slug_hash` is SHA-256 of a per-installation random salt (`app.install_settings.deletion_salt`) and the slug. No names, emails or content. Only the service role reads it.

## Data export

Settings, "Data export", "Download all data" (owners and admins): `/api/w/<slug>/export` streams a ZIP of CSV files (clients, projects, tasks, people, rates, time entries, retainer terms, contracts, billings, teams, project groups, holidays) and a README. Every read uses the caller's own session, so row-level security decides: cost rates (rates file and the entries' cost column) reach owners only. Rows are read and compressed a page of 1,000 at a time. Cells use the Time report's formula-safe CSV helper. Google Calendar data and assistant conversations are not included.

## Installation page

`/install`, linked from the account menu only for addresses in `INSTALL_ADMIN_EMAILS`. The page syncs `app.install_admins`, and each function (`install_overview`, `install_set_creation_mode`, `install_add_creator`, `install_remove_creator`, `install_workspaces`, `install_create_workspace`) checks the caller's confirmed address against that table; neither the browser nor an argument names the administrator. The workspace list has name, people, entries, created date and deletion date only. "Create workspace for someone" creates the workspace with the standard task groups and tasks and an invited owner; the administrator does not join it. `/start` shows the create form only when `may_create_workspace()` allows it.

## Limits and choices to know

- Google token revocation is best effort: when Google cannot be reached, the deletion goes ahead and the error is logged; the person can revoke the app's access in their Google account.
- If a person becomes the only owner of a shared workspace after scheduling their account deletion, the job refuses that account and reports it each day until someone else is an owner.
- An invited person who never signed in is matched by address only for a confirmed account address.
