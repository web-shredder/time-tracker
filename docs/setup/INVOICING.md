# Invoices, estimates and expenses: operator setup

Invoices, Estimates and Expenses are three optional modules. Each starts off in new and existing
workspaces; an owner or admin turns it on in Settings, Modules. With all three off the app
behaves as it did before they existed. Nothing below is needed until a workspace turns one on.

## What the app does and does not do

- It makes invoices and estimates, sends them by email with a PDF and a web link, and records the
  payments a person enters.
- It does not collect payments. There is no card or bank processing. A workspace can print
  payment instructions and a payment link (a page it runs elsewhere) on its invoices.
- It does not sync with accounting software.

## Settings to check

| Setting | Where | What it does |
|---|---|---|
| `APP_URL` | environment | The public address used in the links of invoice and estimate emails. In production, links are built only from `APP_URL` or the platform's production domain; a request's Host header is not used. Without either, no document email is sent. |
| `RESEND_API_KEY`, `BRAND_EMAIL_FROM` | environment | The email provider and sender, as for invitations. Without them the send dialog says email is not set up, and people copy the document's link instead. |
| `EMAIL_DRY_RUN=1` | environment, development only | Records emails instead of sending them. Use it for checks; remove it afterwards. |
| `DOCUMENT_EMAILS_PER_DAY` | environment, optional | The most invoice and estimate emails the whole installation sends in 24 hours, counted per recipient. Default 300. The daily job copies it into the database, where people cannot change it. Each workspace also has its own limit (Settings, Invoice and estimate settings, 50 by default, at most 500). |
| `DOCUMENT_FOOTER=0` | environment, optional | Removes the small "Sent with" line from the foot of PDFs and public pages. |
| `CRON_SECRET` | environment | Protects `/api/cron/invoices`, the daily job (vercel.json, 12:15 UTC) that makes recurring invoices and sends reminders and thank-you notes. It skips workspaces with Invoices off. |

## Storage

Migration 0053 creates the private Supabase Storage bucket `receipts` (10 MB a file; PNG, JPEG,
WebP, GIF and PDF; no SVG). Receipts are uploaded by the browser to a one-time signed upload URL
and checked by the server before they are linked; they are read through signed URLs that last 5
minutes. Deleting a workspace removes its receipts. PDFs are drawn when asked for and are not
stored.

## Migrations

0053 (schema), 0055 (automatic emails only to addresses an owner or admin chose), 0056 (functions
a signed-in person calls), 0058 (invoice deletes on Supabase) and 0060 (deleting an invoice that
has payments). Apply them with `pnpm migrate` like the others.
