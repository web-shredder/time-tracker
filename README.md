# Agency time tracker

A time tracker for agencies, by [Momentic](https://momenticmarketing.com).

Agency time tracker is a web app for agencies to log time, track retainers and read reports on hours, money and people. People log time on a week calendar or with a timer, against client projects, internal projects and time off. Owners and managers see each retainer's hours against its allotment, project budgets, contract renewal dates, team capacity and trends over months.

It runs on Next.js and Supabase. Each agency is a workspace; people sign in with Google and see only what their role allows, enforced by row-level security in Postgres. An optional assistant logs time and answers questions in plain language, with a monthly spend limit per workspace.

![The Time screen: a week of entries on a calendar](docs/images/time-week.png)

![The Retainers report: hours used against each retainer's allotment](docs/images/retainers.png)

## Features

- Time: a day and week calendar where a mouse drag across hours creates an entry, a running timer, and a small timer window that stays on top of other windows.
- Projects of five types: retainer, fixed fee, hourly, internal and time off, with budgets, billable rates per person or per project, and monthly retainer terms with rollover.
- Clients with parent clients, logos fetched from their website, and an active or inactive state.
- A standard task list in groups, per kind of project, with named lists to start from (search and content, paid media).
- Team: roles (owner, admin, manager, member), weekly capacity, teams of people, invitations and joining by email domain.
- Reports: Retainers, Renewals, Time, Capacity, Efficiency, and Trends (agency, client and team health over months).
- Contracts with renewal terms and notice periods, and a daily job that creates notices in the app and, optionally, by email.
- Cost rates that only owners can read.
- An optional assistant with three agents: Log (writes your entries and timer after you confirm), Ask (answers questions, writes nothing) and Manage (creates and changes clients, projects and people after you confirm).
- Import from Harvest: a guided screen an owner runs alone (connect, preview, import with a comparison, map tasks onto the standard list with undo), or the command line.
- Month locks, company holidays, a command menu, and saved column widths.

## About Momentic

Agency time tracker is built and maintained by Momentic, a search and AI innovation agency based in Milwaukee, Wisconsin. Momentic manages owned media for brands (websites, SEO, content and the other organic channels) so a brand is found and recommended when customers search Google or ask ChatGPT, Claude, Gemini or Perplexity.

Momentic built this time tracker to run its own client work: retainers with monthly hours, capacity across a small team, and reports that show which accounts need attention. It is published under the MIT license so other agencies can run it themselves.

Momentic also builds Atlas, a brand management platform that shows what Google and AI assistants say about a brand and what to change.

- Website: https://momenticmarketing.com
- Atlas: https://momenticmarketing.com/atlas
- Legal name: Momentic, LLC
- Location: 316 N Milwaukee St #350, Milwaukee, WI 53202, United States
- LinkedIn: https://www.linkedin.com/company/momentic-seo

## Stack

Next.js 16 (App Router), React 19, TypeScript, Supabase (Postgres, Auth with Google, Storage), the Vercel AI SDK through the Vercel AI Gateway for the assistant, Resend for email, Vitest and PGlite for tests, pnpm.

## Quick start

You need Node.js 22, pnpm (through `corepack enable`), and a Supabase project.

```sh
git clone https://github.com/web-shredder/time-tracker.git time-tracker
cd time-tracker
pnpm install
cp .env.example .env.local    # fill in the four required Supabase values
pnpm migrate --via database   # creates the tables, policies and functions
pnpm dev-user                 # a local password user for development
pnpm dev                      # http://localhost:3000
```

Sign in with the password user, create a workspace, and start logging time. Production sign-in uses Google; the password form exists only in development.

The full setup, including Google sign-in, deployment, the daily notices job, email and the assistant, is in [docs/setup/HUMAN-SETUP.md](docs/setup/HUMAN-SETUP.md). To have an AI coding agent do it, give it this prompt:

> Clone https://github.com/web-shredder/time-tracker and set up this time tracker by following docs/setup/AGENT-SETUP.md from start to finish. Ask me only for the steps marked "Ask the human", and run the verification checklist at the end.

## Documentation

- [docs/setup/AGENT-SETUP.md](docs/setup/AGENT-SETUP.md): step-by-step setup for an AI coding agent, with commands and expected results.
- [docs/setup/HUMAN-SETUP.md](docs/setup/HUMAN-SETUP.md): the same setup, shorter, for a person.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): data model, roles and row-level security, reports, and the assistant.
- [docs/runbook.md](docs/runbook.md): operating the assistant and the notices job.
- [docs/copy-glossary.md](docs/copy-glossary.md): the words the interface uses.

## Development

```sh
pnpm check        # typecheck, lint and tests (the database tests run on PGlite, no server needed)
pnpm build
pnpm check:private-data --generic-only
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE).

## Trademark

The code is MIT licensed. The Momentic name and the Momentic mark (the badge and icon files in `public/`, used as the app's default mark and icons) are trademarks of Momentic and are not licensed under MIT. If you redistribute a fork or offer it as a service, replace them with your own name and artwork using the brand variables (Branding in [docs/setup/AGENT-SETUP.md](docs/setup/AGENT-SETUP.md)). See [TRADEMARKS.md](TRADEMARKS.md).
