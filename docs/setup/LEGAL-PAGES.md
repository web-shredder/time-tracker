# Public home page, privacy policy and terms

The app has three pages that anyone can open without signing in: the home page at `/`, the privacy policy at `/privacy` and the terms of use at `/terms`. Google requires a public home page and a privacy policy on the app's own domain before it publishes the app's Google sign-in, and again before it approves Google Calendar access. A signed-in person who opens `/` goes on to their workspace.

The pages describe what this software does. The operator of each installation sets its own name, address and contact, and reviews the text with its own counsel before relying on it. Until the four required values below are set, both pages show a note that says so.

## Settings

Server-side environment variables, read in `src/brand/legal.ts`. Set them on the host (Vercel: Settings > Environment Variables, Production) and in `.env.local` for development. A value that contains `#` must be quoted in `.env.local`, because dotenv treats an unquoted `#` as the start of a comment.

| Variable | Required | Example | Used for |
|---|---|---|---|
| `BRAND_LEGAL_NAME` | yes | `Example Agency LLC` | who operates the installation, on both pages |
| `BRAND_POSTAL_ADDRESS` | yes | `"100 Example Street #4, Springfield, ZZ 00000"` | postal address for privacy and legal requests |
| `BRAND_PRIVACY_EMAIL` | yes | `privacy@example.com` | the address for privacy requests |
| `BRAND_POLICY_EFFECTIVE_DATE` | yes | `2026-12-01` | the effective date of both pages, YYYY-MM-DD |
| `BRAND_GOVERNING_LAW` | no | `the State of Example, United States` | the governing law clause of the terms |
| `BRAND_DATA_LOCATION` | no | `the United States` | where the database and file storage are hosted |
| `BRAND_SOURCE_URL` | no | `https://example.com/your-fork` | adds an "Open source" link to the home page and a line to the terms |

The canonical URLs of the three pages and the sitemap use `APP_URL` (else the Vercel production domain). `robots.txt` allows `/`, `/privacy` and `/terms` and disallows the rest. The root layout sets a `noindex, nofollow` robots tag, and only those three pages override it.

## Additions for .env.example (to merge after the calendar work)

```
# ---------------------------------------------------------------------------
# Optional: operator of this installation, for the public home, privacy and terms pages
# (src/brand/legal.ts, docs/setup/LEGAL-PAGES.md). Until the first four are set, /privacy and
# /terms show a note asking the operator to set them and review the text with counsel.
# Quote a value that contains "#".
# ---------------------------------------------------------------------------
BRAND_LEGAL_NAME=
BRAND_POSTAL_ADDRESS=
BRAND_PRIVACY_EMAIL=
# YYYY-MM-DD
BRAND_POLICY_EFFECTIVE_DATE=
# Such as: the State of Example, United States
BRAND_GOVERNING_LAW=
# Such as: the United States
BRAND_DATA_LOCATION=
# Source repository URL; adds an "Open source" link to the home page.
BRAND_SOURCE_URL=
```

## Additions for HUMAN-SETUP.md and AGENT-SETUP.md (to merge after the calendar work)

A step after the brand settings:

> **Public pages.** Set `BRAND_LEGAL_NAME`, `BRAND_POSTAL_ADDRESS`, `BRAND_PRIVACY_EMAIL` and `BRAND_POLICY_EFFECTIVE_DATE` (and optionally `BRAND_GOVERNING_LAW`, `BRAND_DATA_LOCATION`, `BRAND_SOURCE_URL`) on the host, then open `/privacy` and `/terms` and read them. They describe what the software does; review them with your own counsel and edit `src/app/_public/PrivacyPolicy.tsx` and `TermsOfUse.tsx` if you run the service differently. In Google Cloud (Google Auth Platform > Branding), enter `https://<your domain>/` as the application home page, `https://<your domain>/privacy` as the privacy policy and `https://<your domain>/terms` as the terms of service, and add your domain to the authorized domains.

## Keeping the policy true

The policy's statements come from the code. When a change alters what the app collects, where it sends data, who can see it or how long it is kept, change `src/app/_public/PrivacyPolicy.tsx` in the same change and update the effective date. The places to check:

- Sign-in data: `app.claim_memberships()` (supabase/migrations/0009_logos.sql), `src/lib/session.ts`.
- Who sees what: row-level security policies (0002_policies.sql, 0012_cost_owner_only.sql, 0036_project_billings.sql).
- Service providers: `src/server/assistant/models.ts` (model ids name the AI provider), `src/server/notices/email.ts` (Resend), `src/server/logos/fetch-icon.ts`.
- Browser storage: `src/ui/columns/TablePrefs.tsx`, `src/app/w/[slug]/_command/CommandMenu.tsx`, `src/app/w/[slug]/timer/window/TimerWindow.tsx`, `src/app/w/[slug]/assistant/storage.ts`.
- Deletion: self-serve workspace, person and account deletion with a 7-day grace period (migration 0040, `docs/setup/DELETION.md`). Archiving a person or client still keeps their details.
- Google Calendar: the calendar section is written for read-only access, a per-person event copy, encrypted tokens and deletion on disconnect. Check it against the calendar code before submitting the Calendar scope to Google.

Google's requirements behind the pages: [App homepage requirements](https://support.google.com/cloud/answer/13807376), [Privacy policy requirements](https://support.google.com/cloud/answer/13806988), [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), and the Limited Use disclosure in the [Google Workspace API user data and developer policy](https://developers.google.com/workspace/workspace-api-user-data-developer-policy).

## Using a policy you already publish

Set `BRAND_PRIVACY_URL` and `BRAND_TERMS_URL` to https addresses of pages you host elsewhere. `/privacy` and `/terms` then redirect to them, so the links on the home page and the sign-in page lead to your own documents. Each is optional and independent. If the installation offers Google Calendar, the policy you link to must describe how Google user data is accessed, used, stored and shared, and include Google's Limited Use statement.
