# Setup guide

This guide lists the setup steps for a person. [AGENT-SETUP.md](AGENT-SETUP.md) has the same steps with the expected result of each step, the exact commands for Vercel, and a troubleshooting section.

## What you need

- Node.js 22 or later and pnpm (`corepack enable`).
- A Supabase account. The free plan is enough to start.
- A Google Cloud account, for sign-in.
- A host for a Next.js app. The steps use Vercel; any Node.js host works.
- Optional: a Resend account for notice emails, and Vercel AI Gateway credits for the assistant.

## 1. Get the code and check it

```sh
git clone https://github.com/web-shredder/time-tracker.git time-tracker
cd time-tracker
pnpm install
pnpm check
```

## 2. Create the database

Create a Supabase project. From its dashboard, copy into a new `.env.local` (start from `cp .env.example .env.local`):

- `NEXT_PUBLIC_SUPABASE_URL`: Project Settings > Data API > Project URL.
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY`: Project Settings > API Keys.
- `DATABASE_URL`: Connect > Connection string > Transaction pooler, with your database password.

Then create the tables:

```sh
pnpm migrate --via database
```

## 3. Try it locally

```sh
pnpm dev-user    # creates a local password user and writes it to .env.local
pnpm dev
```

Open http://localhost:3000, sign in with the email and password from `.env.local`, and create a workspace. To fill a workspace named `e2e` with sample data, run `pnpm seed-dev`. The password form exists only in development.

## 4. Turn on Google sign-in

1. In Google Cloud, create an OAuth client ID of type Web application. Add the redirect URI `https://<project-ref>.supabase.co/auth/v1/callback`.
2. In Supabase, Authentication > Sign In / Providers > Google: paste the client ID and secret.
3. In Supabase, Authentication > URL Configuration: set the Site URL to your app's URL and add `http://localhost:3000/**` and `https://<your-domain>/**` to Redirect URLs.

## 5. Deploy

On Vercel: `npx vercel link`, add the four variables from step 2 and a `CRON_SECRET` (`openssl rand -hex 32`) to production, then `npx vercel deploy --prod`. If the first upload fails, add `--archive=tgz`.

Elsewhere: set the same variables plus `APP_URL`, then `pnpm build && pnpm start`.

Open the app, sign in with Google and create your workspace. You are its owner. Invite people in Team, or add your email domain in Settings > Automatic joining so colleagues join when they sign in.

## 6. The daily notices job

The job creates contract renewal notices. On Vercel it runs daily from `vercel.json`. Elsewhere, call it once a day:

```sh
curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://<your-domain>/api/cron/notices
```

## Optional

- Email: set `RESEND_API_KEY` and `BRAND_EMAIL_FROM` (a sender on a domain verified in Resend). Without both, notices appear in the app only.
- Assistant: on Vercel, add AI Gateway credits to your team. Elsewhere, set `AI_GATEWAY_API_KEY`. Each workspace has a monthly spend limit, $50 by default, in Settings.
- Harvest: Settings > Import from Harvest, as the owner.
- Google Calendar suggestions: in the Google Cloud project of your OAuth client, enable the Google Calendar API, add `<APP_URL>/api/google/calendar/callback` (and `http://localhost:3000/api/google/calendar/callback` for local use) to the client's authorized redirect URIs, and add the scopes `calendar.events.readonly` and `calendar.calendarlist.readonly` to the consent screen. Then set `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` and `CALENDAR_TOKEN_KEY` (`openssl rand -base64 32`), run the migrations and deploy. The calendar scopes are Google "sensitive" scopes: with an External audience and people outside your own Google Workspace, Google shows an unverified-app warning and allows at most 100 people until you complete Google's verification; an Internal audience has neither. AGENT-SETUP.md step 14 has the details.
- Branding: the default mark and icons are trademarks and are not licensed under MIT (see TRADEMARKS.md). If you redistribute a fork or offer it as a service, set `NEXT_PUBLIC_BRAND_NAME`, `NEXT_PUBLIC_BRAND_MARK_URL`, `NEXT_PUBLIC_BRAND_ICON_URL` and `NEXT_PUBLIC_BRAND_APPLE_ICON_URL`, and `NEXT_PUBLIC_BRAND_CREDIT=off` to remove the maker credit on the sign-in page, then deploy again.

## Updating

```sh
git pull && pnpm install && pnpm migrate --via database
```

Then deploy again.
