# Runbook

## Assistant

The assistant (src/server/assistant, src/app/api/w/[slug]/assistant) calls Claude through the Vercel AI Gateway with plain model strings: `anthropic/claude-sonnet-5.5` for the Log and Ask agents and `anthropic/claude-haiku-5.5` for routing (src/server/assistant/models.ts). Most messages are routed by rule (src/server/assistant/router.ts: requests to write go to Log, plain questions to Ask); only the rest pay for the routing call, which adds about a second before the first word.

Authentication is `AI_GATEWAY_API_KEY` when it is set, otherwise the Vercel OIDC token (the AI SDK's gateway provider checks them in that order). On Vercel the OIDC token is set for each deployment and no key is needed. On another host, set `AI_GATEWAY_API_KEY` (Vercel dashboard > AI Gateway > API Keys). For local development on a machine linked to the Vercel project, you can instead pull the OIDC token into an env file Next.js reads:

    vercel env pull .env.development.local

The file is ignored by git (`.env*` in .gitignore); do not print or commit it. The local token expires after about 12 hours; pull it again when the assistant answers "The assistant could not answer" and the server log shows an authentication error.

The gateway refuses Claude models while the team has no AI Gateway credits ("Free tier users do not have access to this model"). The panel then shows "The assistant's AI Gateway account has no credits."

Spend:

- Each workspace has a monthly limit, `workspaces.assistant_monthly_limit_cents` (default $50), which owners and admins change in Settings.
- Before any model call the route reserves the most the request can spend (`public.assistant_reserve`, under a per-workspace advisory lock) and refuses with "The assistant has reached this workspace's monthly limit." when the reservation does not fit. The answer settles the reservation to its real spend (`public.assistant_settle`). A pending reservation counts in full until settled; one older than 15 minutes is settled at its reserved amount by the next reservation.
- A request stopped before a step reports its usage is counted at that step's worst case, capped at the reservation. A model call that fails before it streams anything (a gateway refusal, an expired token) is counted at zero, since nothing was charged.
- The agents ask the gateway to cache the prompt prefix (`providerOptions.gateway.caching = "auto"`), so later steps and later requests of a conversation read the instructions and tool definitions at the cached price.
- Rows are in `assistant_usage`; a person reads their own, owner and admin read the workspace's.

Rate limit: 20 requests per person per minute, counted in memory on each server instance (src/server/assistant/rate-limit.ts). With several instances a person can reach the limit on each; move the count to a shared store if that matters.

The conversation is kept only in the browser tab's session storage, keyed by workspace and user, and cleared at sign-out.

## Notices job

The notices job creates contract notices and rolls automatic renewals forward. Vercel Cron calls `GET /api/cron/notices` once a day at 11:00 UTC (`vercel.json`); on another host, call it once a day from any scheduler with the header below. Each workspace runs on its own date, today in the workspace's time zone.

Security: the route compares the `Authorization` header with `Bearer ` plus `CRON_SECRET` and answers 401 to anything else, including every request when `CRON_SECRET` is not set. Vercel sends that header on cron requests when the project has the variable. To rotate `CRON_SECRET`, set a new value with `vercel env add CRON_SECRET production --force` from the repository directory, without printing it, and redeploy.

What one run does, per workspace (`public.run_contract_notices`, migrations 0015 to 0017, called by `src/server/notices/job.ts`):

1. An automatic contract whose end date has passed renews from the day after, for its renewal term, and gets a "Contract renewed" notice.
2. For each project's current contract (the latest start date), the notices due today are created: the most recent milestone reached before the notice deadline (90, 60, 30, 14 and 7 days, and the day itself; automatic and by-agreement contracts), before the end date (30 and 7 days; contracts that do not renew automatically), and the day after the end (by-agreement and non-renewing contracts, up to 7 days late). Owners and admins choose the milestones in Settings.
3. Recipients are the workspace's active owners and admins, the contract's responsible person, and the managers of the project when Settings says so. Each gets a `notice_reads` row with their own read and dismissed state.
4. Each new recipient is emailed (below).

Running twice in a day adds nothing: renewals are keyed by `(project_id, starts_on)` and `renewed_from`, notices by `(contract_id, kind, milestone)`, emails by `notice_reads.email_status` and a Resend idempotency key. Missed days catch up on the next run. A workspace that fails is reported and the others still run; inside a workspace, a contract that fails is returned as a `failed` action and written to `audit_log` (`contract_renewal_failed`, `contract_notice_failed`), and the rest still run. The route answers 500 when any workspace failed; the details are in the function log.

Run it by hand:

    pnpm tsx scripts/run-notices.ts --workspace e2e --dry-run
    pnpm tsx scripts/run-notices.ts --workspace e2e
    pnpm tsx scripts/run-notices.ts --workspace e2e --date 2027-03-01

`--dry-run` prints what would happen and changes nothing. `--date` runs as if today were that date. Without `--workspace` it runs every workspace. The script reads `.env.local` and uses the service key.

Email: notices are emailed through Resend (`src/server/notices/email.ts`) when both `RESEND_API_KEY` and `BRAND_EMAIL_FROM` are set; otherwise each recipient is recorded as `no_provider` and notices appear in the app only. There are no default addresses. `BRAND_EMAIL_FROM` is the sender, on a domain verified in Resend, and `BRAND_REPLY_TO` the optional reply-to address (the older names `NOTICE_FROM` and `NOTICE_REPLY_TO` are still read). Email goes only to the members in `notice_reads`, at the email on their member row. When Resend answers 429 (a rate limit or the plan's daily or monthly quota), the run stops sending, the delivery is recorded as `pending`, and the next daily run tries again; after 3 days of pending it is recorded as `failed`. `notice_reads` holds the status, the provider message id, the error and the time of each attempt.

Timesheet reminders: `/api/cron/reminders` runs every hour at minute 5 (`vercel.json`; hourly cron jobs need a Vercel plan that allows them). For each workspace with Settings > Timesheet reminder on, it reads the local weekday and hour in the workspace's time zone and, on the chosen day from the chosen hour, emails each person who tracks time, has signed in and has not turned their reminder off, when their logged hours are short of their capacity for the week (holidays and time off left out) by more than the threshold (`src/server/reminders/job.ts`). `reminder_sends` holds one row per person and week, so later runs that day send nothing more. A 429 stops the run and records `pending`; the next hourly run that day tries again, and after the day it becomes `failed`. Links use only `APP_URL` or the production domain.

Invitation emails: inviting a person, the Installation page's Create workspace and the assistant's invite email the invited address when email is set up and the workspace may send them (`src/server/invitations/`, migrations 0043 and 0045). `invitation_sends` holds each send. `EMAIL_DRY_RUN=1` makes every email a log line instead (development only).
