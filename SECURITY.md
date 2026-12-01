# Security

## Reporting a vulnerability

Email product@momenticmarketing.com with a description of the problem, the steps to reproduce it, and the version or commit you tested. Do not open a public issue or pull request for a vulnerability. <!-- private-data-check: allow (the published security contact) -->

You will get a reply within five working days. Please give the maintainers a reasonable time to release a fix before you disclose the issue publicly.

## Scope

Reports about this repository's code are in scope, in particular:

- a person reading or changing data their role does not allow (row-level security, server actions, the assistant's tools);
- cost data visible to anyone other than an owner;
- the notices endpoint running without the correct `CRON_SECRET`;
- secrets exposed to the browser or written to logs.

Problems in Supabase, Vercel, Google or other services should be reported to those vendors.

## Running your own install

You are responsible for your deployment's secrets. Keep `SUPABASE_SECRET_KEY`, `DATABASE_URL`, `CRON_SECRET`, `RESEND_API_KEY` and `AI_GATEWAY_API_KEY` out of the repository and out of browser code (only `NEXT_PUBLIC_` variables reach the browser), and do not set `ALLOW_PASSWORD_SIGN_IN` in production.
