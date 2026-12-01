# Contributing

Thank you for helping. This file explains how to run the project and what a change needs before review.

## Running it

Follow the quick start in the [README](README.md). The checks need no database:

```sh
pnpm install
pnpm check        # tsc, eslint and vitest; the database tests run on PGlite in memory
pnpm build
```

## What a change needs

- `pnpm check` and `pnpm build` pass.
- A change to the schema is a new file in `supabase/migrations/`, numbered after the last one. Do not edit a migration that has been released; installs apply each file once and record it by filename.
- A change to who can read or write something comes with a test in `tests/db/` that signs in as each role (see `tests/db/fixtures.ts`) and checks both what is allowed and what is refused.
- Write a formula (reports, trends, durations, dates) as a pure function in `src/domain/`, with unit tests.
- Interface text uses the words in [docs/copy-glossary.md](docs/copy-glossary.md).
- `pnpm check:private-data --generic-only` reports no findings. Use addresses at `example.com` or another reserved domain in tests and docs, and do not commit `.env.local` or real keys.

## Pull requests

Describe what changed and why, how you tested it, and include a screenshot for a visible change. Keep each pull request to one change.

## Security issues

Do not open a public issue for a vulnerability. See [SECURITY.md](SECURITY.md).
