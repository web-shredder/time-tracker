# Public demo

A public demo lets anyone open a workspace of invented data at `/demo`, without an account, and see every screen an owner sees, including cost and margin. Nothing in it can be changed. It is off on every installation until an installation administrator turns it on for one workspace.

## Set it up

1. Apply the migrations (`pnpm migrate`); the demo needs migration 0057.
2. Seed the demo workspace:

   ```sh
   pnpm seed-dev --demo
   ```

   This creates or refreshes the workspace with slug `demo`: an invented agency, twelve clients (two under a parent client), retainers with terms, fixed-fee and hourly projects with budgets, internal projects and time off, six people with billable and cost rates, thirteen months of entries ending today, tasks, teams, project groups, billed amounts, contracts, notices, AI usage and closed months. It also turns on the three optional modules, Invoices, Estimates and Expenses, with sample data: client contacts, invoices in each state (draft, sent, late, partly paid, paid and written off), estimates in each state, two recurring schedules and last month's and this month's expenses with one receipt. Sent invoices and estimates are marked sent directly, so no email or invoice message is made. Every address is at a reserved example domain. It also makes the demo's sign-in (`demo-visitor@bramblecote.example`, no password), linked to the workspace's owner. Running it again replaces the dated rows and keeps the ids of people, clients and projects. It refuses to touch a `demo` workspace that anyone with a real address can sign in to.
3. Sign in as an installation administrator (`INSTALL_ADMIN_EMAILS`), open Installation from the account menu, and turn on Public demo for the workspace. The database accepts only a workspace where every person who can sign in has an address at an example domain (RFC 2606), so a real agency's workspace cannot be made public by mistake. Turning it on revokes the workspace's API tokens. At most one workspace is the demo.
4. On Vercel, the daily job `/api/cron/demo` (vercel.json, with `CRON_SECRET`) reseeds the `demo` workspace so its dates end today. It does nothing while the demo is off.

The sign-in page, the home page and the help pages link to `/demo` ("Explore the demo") only while a demo is on; with none, `/demo` is the not-found page. Whether a demo is on is checked at most every hour for these links and the `/demo` page, and every minute when a visitor starts the demo.

## How a visitor gets in

`/demo` is a page of its own: the brand mark, "Explore the demo", one sentence, an "Open the demo" button and a link to sign in. It sends a link preview (title, description and an image of the Time screen) and a canonical URL, and search engines may index it (`robots.txt` allows `/demo` and its preview image, and the sitemap lists it while a demo is on). The button is a form that posts to `/demo/start`. In a person's browser with JavaScript on, the page posts that form by itself as soon as it loads, so a visitor lands in the demo in about a second; it does not when the user agent looks like a crawler, link previewer or script (`src/lib/demo/crawler.ts`), or when the person came back to the page with the back button. With JavaScript off, the button works the same way.

`/demo/start` is answered by the proxy (`src/proxy.ts`). A POST from the app's own page sets one cookie, `tt_demo`, and redirects (303) to the demo's Time screen. The cookie is httpOnly, lasts seven days and holds only the demo's slug and an expiry, signed with a key derived from `SUPABASE_SECRET_KEY`. It is not a Supabase credential. For a request to `/w/demo/...` or `/api/w/demo/...` from a browser with the cookie, the proxy adds a signed request header; with that header, the server reads the workspace as the demo's sign-in, whose Supabase session only the server holds (one per server instance, renewed in memory, and the daily job signs out the others). Every other path, such as another workspace, `/account`, `/install` and `/start`, ignores the cookie.

`/demo/start` starts no demo for:

- a GET (a typed address or a crawler following a link) or a post from a crawler's user agent: both are sent back to `/demo` without a cookie;
- a post from another website: browsers send `Sec-Fetch-Site` and `Origin` with a form post, and the proxy answers 403 unless the post is same-origin. Only the demo cookie is at stake (it changes nothing in a person's own session or workspaces, and signing in removes it), but no other website can put a visitor into the demo;
- any post while no workspace is the demo: 404.

A signed-in person who opens `/demo` keeps their own session: the demo's pages use the demo's sign-in, and the banner offers "Back to" their workspace. Signing in removes the demo cookie.

## What is refused

- The database refuses every insert, update and delete made with the demo's sign-in, in any workspace, also inside security definer functions, and every write with anyone's session to a demo workspace (`app.block_pending_deletion`, on every workspace table, plus the person-level tables). Creating a workspace, joining one by domain and scheduling a deletion are refused with it.
- In a demo workspace nobody, the secret key included, can add assistant usage, invitation or reminder emails, API tokens, Google Calendar or Asana connections or invoice messages, and notices there are never emailed.
- The assistant panel shows that it is off; its route answers 403 before reading the session. The read API, the AI usage API, the Harvest-compatible API (no token can exist) and the data export refuse. Logo uploads, invitations, Asana, Google Calendar changes and the Harvest import refuse before they use the secret key.
- On the public page of a demo estimate (`/estimate/...`), Accept and Decline refuse, because that answer is written with the secret key.
- Settings are shown disabled, the timer and the quick entry row are left out, and any other attempted change answers "The demo is read-only."
- Starting the demo at `/demo/start` is limited to 10 a minute per address and the demo's pages to 240, counted in memory per server instance. `/demo/start` and the demo's pages under `/w/` send `noindex`, and `robots.txt` keeps crawlers out of both; only the `/demo` page is indexed.
