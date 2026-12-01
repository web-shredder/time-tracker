# Setup guide for an AI coding agent

This guide installs Agency time tracker from a fresh clone to a working production deployment. Follow the steps in order. Each step lists the commands to run, the result to expect, and what to do when the result differs. Steps marked **Ask the human** need a person: creating accounts, accepting terms, paying, approving OAuth consent, or changing DNS. Do those by asking the person for the specific value or action named in the step, then continue.

Rules for the agent:

- Never print secret values (keys, passwords, connection strings, tokens) in your output or in files other than `.env.local` and the hosting provider's environment settings. When you need to confirm that a variable is set, print its name only, for example `grep -c '^SUPABASE_SECRET_KEY=.' .env.local`.
- Never commit `.env.local` or any other `.env*` file except `.env.example`. The `.gitignore` already excludes them.
- Run commands from the repository root unless a step says otherwise.
- When a step's result differs from the expected result, check the Troubleshooting section at the end before changing code.

To start, a person can paste this prompt into their agent:

> Clone https://github.com/web-shredder/time-tracker and set up this time tracker by following docs/setup/AGENT-SETUP.md from start to finish. Ask me only for the steps marked "Ask the human", and run the verification checklist at the end.

## Contents

1. Prerequisites
2. Install dependencies and run the checks
3. Create a Supabase project and collect its values
4. Write .env.local
5. Run the migrations
6. First local run with a password user
7. Enable Google sign-in
8. Deploy on Vercel (or another host)
9. The daily notices job
10. Optional: notice emails with Resend
11. Optional: the assistant
12. Optional: import from Harvest
13. Optional: branding
14. Optional: Google Calendar suggestions
15. Create the first workspace in production
16. Updating
17. Verify the install
18. Troubleshooting

## 1. Prerequisites

Run:

```sh
node --version
corepack enable && pnpm --version
git --version
```

Expected: Node.js 22 or later (the scripts use `process.loadEnvFile`, added in Node 21.7), pnpm 11 (corepack installs the version in `package.json` under `packageManager`), and any recent git.

If Node is older than 22, ask the human to install Node 22 or later (for example from nodejs.org or with a version manager), then run the commands again.

Accounts needed later. **Ask the human** which of these they already have, and to create the missing ones when their step comes:

- Supabase (required): supabase.com.
- Google Cloud (required for production sign-in): console.cloud.google.com.
- Vercel (recommended host; any Node.js host works): vercel.com.
- Resend (optional, for notice emails): resend.com.

## 2. Install dependencies and run the checks

```sh
pnpm install
pnpm check
```

Expected: `pnpm install` ends without errors. `pnpm check` runs TypeScript, ESLint and Vitest and ends with a line like `Test Files  93 passed (93)`. The database tests run on PGlite in memory and need no database or network.

If `pnpm check` fails on a clean clone, stop and report the failing test names to the human; do not change code to make them pass.

## 3. Create a Supabase project and collect its values

**Ask the human** to create a Supabase project, or to give you a Supabase personal access token so you can create it with the CLI. Either way the result is a project with a database password the human chose.

Dashboard path (the human does this): supabase.com > New project > choose an organization, a name, a database password and a region > Create new project. Wait until the project shows as ready.

CLI path (you do this, with the human's access token in `SUPABASE_ACCESS_TOKEN`; it may create a paid resource, so confirm the organization and plan with the human first):

```sh
npx supabase@latest projects create time-tracker --org-id <org-id> --db-password <password> --region <region>
npx supabase@latest projects api-keys --project-ref <project-ref>
```

Collect these four values. **Ask the human** for any you cannot read yourself:

| Variable | Where it is |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Project Settings > Data API > Project URL, `https://<project-ref>.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Project Settings > API Keys > Publishable key (`sb_publishable_...`) |
| `SUPABASE_SECRET_KEY` | Project Settings > API Keys > Secret keys (`sb_secret_...`) |
| `DATABASE_URL` | The Connect button at the top of the dashboard > Connection string > Transaction pooler (port 6543), with the database password in place of `[YOUR-PASSWORD]` |

The scripts that need a long connection (migrations, the Harvest import) move port 6543 to 5432 on the same host, which is Supabase's session pooler. You do not need a second connection string.

Expected: four non-empty values.

## 4. Write .env.local

```sh
cp .env.example .env.local
```

Fill in the four values from step 3 in `.env.local`. Leave the optional sections empty for now. Then confirm without printing values:

```sh
for v in NEXT_PUBLIC_SUPABASE_URL NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY SUPABASE_SECRET_KEY DATABASE_URL; do
  printf '%s ' "$v"; grep -c "^$v=." .env.local
done
```

Expected: each name followed by `1`.

## 5. Run the migrations

```sh
pnpm migrate --via database --dry-run
pnpm migrate --via database
pnpm migrate --via database --dry-run
```

Expected:

- The first dry run prints `Migrating through the database connection.`, then one `would apply  00NN_name.sql` line per file in `supabase/migrations/`, then `Dry run: nothing changed.`
- The real run prints `apply  00NN_name.sql` for each file and ends with `Applied N migration(s).`
- The last dry run prints `Database is up to date.`

The script records each applied file in `app.schema_migrations` and runs each file in its own transaction, so a failed file leaves nothing behind and the next run starts from it. The migrations also create the public Storage bucket `logos` for client and workspace logos.

Alternative without a database password: with a Supabase personal access token in `SUPABASE_ACCESS_TOKEN` (or in the file named by `SUPABASE_ACCESS_TOKEN_FILE`, default `~/.supabase/access-token`), run `pnpm migrate --via api`. It sends the same SQL through the Supabase Management API.

## 6. First local run with a password user

This step works before Google sign-in is set up. The password form exists only in development builds and only with `ALLOW_PASSWORD_SIGN_IN=1`.

```sh
pnpm dev-user
pnpm dev
```

Expected: `pnpm dev-user` prints `Added E2E_EMAIL, E2E_PASSWORD, ALLOW_PASSWORD_SIGN_IN to .env.local.` (first run only) and `Created e2e@timetracker.test (...), confirmed.` `pnpm dev` serves the app at http://localhost:3000.

Check the server answers:

```sh
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3000/sign-in
```

Expected: `200`.

To see the app with sample data, sign in at http://localhost:3000/sign-in with the email and password from `.env.local` (the agent can do this with a browser tool; do not print the password), create a workspace on the Create a workspace screen with Workspace name `E2E` and Web address `e2e`, then run:

```sh
pnpm seed-dev
```

Expected: a line that starts `Seeded e2e:` and counts the invented clients, projects, people and entries. The seed script refuses any workspace other than `e2e`.

Stop the dev server before step 8.

## 7. Enable Google sign-in

Production sign-in is Google only. The app does not offer email links or passwords in production.

**Ask the human** to do the Google Cloud part, because it needs their Google account and the consent screen is published under their name:

1. In console.cloud.google.com, create or choose a project.
2. APIs & Services > OAuth consent screen: choose External (or Internal for a Google Workspace organization), fill in the app name and support email, and add the scopes `openid`, `email` and `profile`.
3. APIs & Services > Credentials > Create credentials > OAuth client ID > Web application.
4. Under Authorized redirect URIs add `https://<project-ref>.supabase.co/auth/v1/callback` (the Supabase project URL from step 3 followed by `/auth/v1/callback`).
5. Copy the Client ID and Client secret.

Then in the Supabase dashboard (the human, or you with dashboard access):

1. Authentication > Sign In / Providers > Google: turn it on and paste the Client ID and Client secret. Save.
2. Authentication > URL Configuration:
   - Site URL: the production URL, for example `https://time.example.com` (use `http://localhost:3000` until you have one).
   - Redirect URLs: add `http://localhost:3000/**` and `https://<production-domain>/**`. The app sends people back to `/auth/callback?next=...`, so the pattern must allow a path and a query string.

Expected: on http://localhost:3000/sign-in, Continue with Google opens Google's account chooser and, after choosing an account, returns to the app at `/start` (no workspace yet) or the workspace's Time screen. Only the human can complete the Google screen.

## 8. Deploy on Vercel (or another host)

### Vercel

**Ask the human** to create a Vercel account and, if needed, a team, and to log the CLI in with `npx vercel login`. Then:

```sh
npx vercel link
```

Add each variable to production without printing it. Run this for each name in the list below; it reads the value from `.env.local`:

```sh
v=NEXT_PUBLIC_SUPABASE_URL
grep "^$v=" .env.local | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' | tr -d '\n' | npx vercel env add "$v" production
```

Names to add: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `DATABASE_URL`, and `CRON_SECRET` (step 9). Add the optional ones from steps 10, 11 and 13 when you set them up. Never add `ALLOW_PASSWORD_SIGN_IN`, `E2E_EMAIL` or `E2E_PASSWORD` to production.

Deploy:

```sh
npx vercel deploy --prod
```

Expected: the command prints a production URL. If the upload fails on the first deploy (an error about too many files or a failed upload), run `npx vercel deploy --prod --archive=tgz`, which uploads one compressed archive.

Custom domain (optional). **Ask the human** for the domain and for access to its DNS:

```sh
npx vercel domains add time.example.com
```

The command prints the DNS record to create (usually a CNAME to `cname.vercel-dns.com` for a subdomain). After the human creates it, Vercel issues the certificate; until then the domain answers with a certificate error. Check with `npx vercel domains inspect time.example.com`. Then set `APP_URL` to `https://time.example.com` in production, update the Supabase Site URL and Redirect URLs (step 7), and deploy again.

Expected after deploy: `curl -s -o /dev/null -w '%{http_code}\n' https://<production-url>/sign-in` prints `200`.

### Another host

The app is a standard Next.js server:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm start            # listens on port 3000; set PORT to change it
```

Set the same environment variables in the host's settings, plus `APP_URL` (the public origin, used in email links). Put the app behind HTTPS. The assistant needs `AI_GATEWAY_API_KEY` off Vercel (step 11), and the notices job needs an external scheduler (step 9).

## 9. The daily notices job

The job creates contract notices and rolls automatic renewals forward. It runs at `GET /api/cron/notices`, which answers `401` unless the request includes the header `Authorization: Bearer <CRON_SECRET>`, and answers `401` to every request when `CRON_SECRET` is not set.

Create the secret and add it to `.env.local` and production:

```sh
printf 'CRON_SECRET=%s\n' "$(openssl rand -hex 32)" >> .env.local
grep '^CRON_SECRET=' .env.local | cut -d= -f2- | tr -d '\n' | npx vercel env add CRON_SECRET production
npx vercel deploy --prod
```

On Vercel, `vercel.json` already schedules the job daily at 11:00 UTC, and Vercel sends the header when the project has `CRON_SECRET`. Elsewhere, call it once a day from any scheduler:

```sh
curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://<production-url>/api/cron/notices
```

Expected: without the header, `401`. With it, a JSON body like `{"ok":true,"workspaces":1,"failed":0,"lines":[...]}`. Running it twice in a day adds nothing. To run it by hand without HTTP: `pnpm tsx scripts/run-notices.ts --dry-run`.

## 10. Optional: notice emails with Resend

Without this step, notices appear in the app only.

**Ask the human** to create a Resend account, add and verify a sending domain (Resend shows DNS records to create), and create an API key with sending access.

Set in `.env.local` and production:

- `RESEND_API_KEY`: the key.
- `BRAND_EMAIL_FROM`: a sender on the verified domain, such as `Agency time tracker <notices@time.example.com>`. A bare address such as `notices@time.example.com` is sent with the product name as the display name.
- `BRAND_REPLY_TO` (optional): where replies go.

Email is sent only when both `RESEND_API_KEY` and `BRAND_EMAIL_FROM` are set; there are no default addresses. Expected: Settings > Notices in the app shows "Email delivery: on." after the next deploy.

The same settings send invitation emails: inviting a person from Team, creating a workspace for someone on the Installation page, and the assistant's invite each email the invited address once, with a sign-in link built from `APP_URL` (or Vercel's production domain; in production without either, no email with a link is sent). Invitation emails go out only when workspace creation is by invitation, when a workspace owner is on the allowed creators list, or from the Installation page; other workspaces get the link to send by hand. Limits, held in the database: one per invited person per 10 minutes, 20 per workspace, 30 per inviting person and `INVITATION_EMAILS_PER_DAY` (default 300) per installation in 24 hours. The Installation page lists the emails sent per workspace per day. Without email, the screen shows the link to send by hand. For browser checks on a development server with a real key, set `EMAIL_DRY_RUN=1` in `.env.local`: every email is written to the server log and nothing is sent.

## 11. Optional: the assistant

The assistant calls Claude models through the Vercel AI Gateway (`src/server/assistant/models.ts`).

- On Vercel: the deployment's OIDC token authenticates with the gateway; no key is needed. **Ask the human** to add AI Gateway credits to the Vercel team (Vercel dashboard > AI Gateway); without credits the assistant answers "The assistant's AI Gateway account has no credits."
- Elsewhere, or for local development: **ask the human** to create an AI Gateway API key (Vercel dashboard > AI Gateway > API Keys) and set it as `AI_GATEWAY_API_KEY`. On a machine linked to the Vercel project, `npx vercel env pull .env.development.local` also works; that token expires after about 12 hours.

Spend control: each workspace has a monthly limit, $50 by default, which owners and admins change in Settings. Before each model call the server reserves the most the request can spend and refuses the request when the reservation does not fit the limit. Each person may send 20 requests a minute. Details are in `docs/runbook.md`.

Expected: in the app, open the assistant panel and ask "How many hours did I log this week?". It answers with a number from your entries.

## 12. Optional: import from Harvest

An owner can import a Harvest account into a workspace: Settings > Import from Harvest, a guided page in five steps (connect, preview, import, map tasks, next steps). The token is used for each request only and is not stored. Details, the size limit and the fake Harvest API for testing: docs/setup/IMPORT.md.

From the command line, with `HARVEST_ACCOUNT_ID`, `HARVEST_TOKEN` and `DATABASE_URL` in `.env.local`:

```sh
pnpm harvest:import --workspace <slug> --dry-run
pnpm harvest:import --workspace <slug>
pnpm harvest:reconcile --workspace <slug>
```

Expected: the dry run prints counts per phase and rolls back. Running the import again later updates records in place.

## 13. Optional: branding

With no brand variables the app shows "Agency time tracker" with the default mark and icons in `public/`. Those are trademarks and are not licensed under MIT (see TRADEMARKS.md): if you redistribute a fork or offer it as a service, replace them. To show your own name and artwork, put the files in `public/` (or host them) and set:

| Variable | Use |
|---|---|
| `NEXT_PUBLIC_BRAND_NAME` | Name in the top bar, the sign-in page and the browser tab |
| `NEXT_PUBLIC_BRAND_MARK_URL` | Square mark beside the name, such as `/my-mark.svg` |
| `NEXT_PUBLIC_BRAND_ICON_URL` | Browser tab icon |
| `NEXT_PUBLIC_BRAND_APPLE_ICON_URL` | iOS home screen icon, a 180 x 180 PNG |
| `NEXT_PUBLIC_BRAND_SUPPORT_EMAIL` | Support address; the email reply-to when `BRAND_REPLY_TO` is empty |
| `NEXT_PUBLIC_BRAND_CREDIT` | `off` removes the maker credit at the foot of the sign-in page |

`NEXT_PUBLIC_` values are built into the browser code, so deploy again after changing them.

## 14. Optional: Google Calendar suggestions

Each person can connect their own Google Calendar from the Time screen. Their events then show on the calendar as outlined suggestions, and a click logs one as an entry; the app remembers the project and task for events with the same name. The app asks Google only for `https://www.googleapis.com/auth/calendar.events.readonly` (read events), plus `calendar.calendarlist.readonly` when a person chooses calendars other than their primary one. Without the three variables below, the feature is hidden.

**Ask the human** to do the Google Cloud part (their console, their consent screen):

1. In the Google Cloud project of the OAuth client (the sign-in client from step 7 works, or a new Web application client): APIs & Services > Library > Google Calendar API > Enable.
2. APIs & Services > Credentials > the OAuth client > Authorized redirect URIs: add `<APP_URL>/api/google/calendar/callback` for production (for example `https://time.example.com/api/google/calendar/callback`) and `http://localhost:3000/api/google/calendar/callback` for local development. Save.
3. Google Auth Platform > Data access (or OAuth consent screen > Scopes): add `.../auth/calendar.events.readonly` and `.../auth/calendar.calendarlist.readonly`.

Know before you turn it on: the calendar scopes are Google "sensitive" scopes. With the consent screen's audience set to External and people outside the app's own Google Workspace organization connecting, Google shows its unverified-app warning before the consent screen and allows at most 100 people until the operator completes Google's app verification (APIs & Services > OAuth consent screen > Publish and verify). With the audience set to Internal, only people in that Google Workspace organization can connect, and there is no warning and no limit.

Then set the variables in `.env.local` and production without printing them (`GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET` are the OAuth client's ID and secret):

```sh
printf 'CALENDAR_TOKEN_KEY=%s\n' "$(openssl rand -base64 32)" >> .env.local
for v in GOOGLE_OAUTH_CLIENT_ID GOOGLE_OAUTH_CLIENT_SECRET CALENDAR_TOKEN_KEY; do
  grep "^$v=" .env.local | cut -d= -f2- | tr -d '\n' | npx vercel env add "$v" production --force
done
pnpm migrate --via database
npx vercel deploy --prod
```

`CALENDAR_TOKEN_KEY` encrypts the stored Google tokens (AES-256-GCM). Keep it; changing it means every person connects again. Set `APP_URL` in production so the redirect URI matches the one in Google Cloud.

Expected: the Time screen shows "Connect Google Calendar". Clicking it opens Google's consent screen with the person's account chosen; after Allow, the Time screen says "Google Calendar connected." and shows their unlogged events this week. `curl -s -o /dev/null -w '%{http_code}\n' https://<url>/api/google/calendar/start` prints `302` (to sign-in) when the variables are set and `404` when they are not. To see suggestions locally without Google, run `pnpm seed-calendar-dev` after `pnpm seed-dev`; it adds invented events for the E2E user in the `e2e` workspace only.

## 15. Create the first workspace in production

**Ask the human** to open the production URL, sign in with Google, and create the workspace on the Create a workspace screen (a Workspace name and a Web address such as `acme`). The person who creates a workspace is its owner.

To let colleagues join without invitations, the owner adds the company email domain in Settings > Automatic joining; people who sign in with Google at that domain join as members. Otherwise invite people by email in Team.

Expected: the workspace's Time screen at `https://<production-url>/w/<slug>/time`.

## 16. Updating

```sh
git pull
pnpm install
pnpm check
pnpm migrate --via database
npx vercel deploy --prod      # or pnpm build && restart the server elsewhere
```

Run the migrations before deploying the new code. Migrations only add to the schema in order, and the script skips files already applied.

## 17. Verify the install

Run each check and compare with the expected result.

| Check | Command | Expected |
|---|---|---|
| Code checks | `pnpm check` | `Test Files  N passed (N)`, no failures |
| Build | `pnpm build` | ends with the route list and no errors |
| Schema | `pnpm migrate --via database --dry-run` | `Database is up to date.` |
| Sign-in page | `curl -s -o /dev/null -w '%{http_code}\n' https://<url>/sign-in` | `200` |
| Cron refuses without the secret | `curl -s -o /dev/null -w '%{http_code}\n' https://<url>/api/cron/notices` | `401` |
| Cron runs with the secret | `curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://<url>/api/cron/notices` | JSON with `"ok":true` |
| No secrets in the repository | `pnpm check:private-data --generic-only` | `no findings.` |
| Google sign-in | **Ask the human** to sign in on the production URL | the browser shows `/start` or the Time screen |
| Assistant (if set up) | ask it "How many hours did I log this week?" | a number from the entries |
| Email (if set up) | Settings > Notices | "Email delivery: on." |
| Google Calendar (if set up) | `curl -s -o /dev/null -w '%{http_code}\n' https://<url>/api/google/calendar/start` | `302` |

Report the results to the human as a table with each check and its result.

## 18. Troubleshooting

**Migrations or the Harvest import fail partway through a long run, or statements seem to run outside the transaction.** Supabase's transaction pooler (port 6543) can drop a connection in the middle of a long transaction; in this project's history an import connection dropped after about 35 minutes. The scripts move port 6543 to 5432 (the session pooler on the same host). If your `DATABASE_URL` uses another host or port, set `MIGRATE_DATABASE_URL` (migrations) or `IMPORT_DATABASE_URL` (import) to a session-mode or direct connection string.

**Google sign-in returns to the sign-in page with an error, or Google shows `redirect_uri_mismatch`.** Two allow lists must match. In Google Cloud the redirect URI must be exactly `https://<project-ref>.supabase.co/auth/v1/callback`. In Supabase, Authentication > URL Configuration > Redirect URLs must include the app's origin with `/**`, for example `https://time.example.com/**`; otherwise Supabase sends people to the Site URL instead of `/auth/callback`, and the app does not receive the sign-in code. Add each origin you use (localhost, the Vercel preview or production URL, the custom domain).

**Connect Google Calendar shows "Error 400: redirect_uri_mismatch".** The OAuth client in Google Cloud does not list `<APP_URL>/api/google/calendar/callback` exactly (scheme, host, path). Add it, or set `APP_URL` to the origin that is listed.

**Google shows "This app isn't verified".** The calendar scopes are sensitive and the consent screen's audience is External. People can continue through "Advanced" while the app has fewer than 100 people; complete Google's verification for more, or use an Internal audience (see step 14).

**A person sees "Google Calendar stopped sharing your events".** Google refused the saved access (the person removed it in their Google Account, changed their password, or the refresh token expired). Reconnect on the same line. On a consent screen in Testing status, Google expires refresh tokens after 7 days.

**A new custom domain answers with a certificate error.** Vercel issues the certificate only after the DNS record uses Vercel's address. Check the record with `dig +short time.example.com` and the status with `npx vercel domains inspect time.example.com`, then wait; issuance usually takes minutes after DNS is correct.

**The first `vercel deploy` fails while uploading files.** Deploy with `npx vercel deploy --prod --archive=tgz`, which uploads one compressed archive instead of each file.

**`pnpm migrate` says no Supabase access token.** Without `--via`, the script uses the Management API when it finds a token and the database connection otherwise. Pass `--via database` and make sure `DATABASE_URL` is set, or set `SUPABASE_ACCESS_TOKEN`.

**The assistant answers "The assistant could not answer. Try again."** The gateway refused the credentials. On Vercel, check that the deployment is recent (the OIDC token is per deployment). Elsewhere, check `AI_GATEWAY_API_KEY`. Locally, a pulled OIDC token expires after about 12 hours; pull it again or use a key.

**Notices do not arrive by email.** Settings > Notices shows whether email delivery is on. Both `RESEND_API_KEY` and `BRAND_EMAIL_FROM` must be set in production, and the sender's domain must be verified in Resend. Each recipient's delivery status is stored in `notice_reads.email_status`.

**The password form does not show on /sign-in.** It shows only in development (`pnpm dev`) with `ALLOW_PASSWORD_SIGN_IN=1` in `.env.local`. This is intended; production uses Google.

**Logos do not upload.** The `logos` Storage bucket is created by migration `0009_logos.sql`. Check Storage in the Supabase dashboard; if the bucket is missing, the migrations did not run against this project.
