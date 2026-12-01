/**
 * Runs the daily notices job (src/server/notices/job.ts) from the command line, with the same
 * logic as the cron route.
 *
 *   pnpm tsx scripts/run-notices.ts                          every workspace, today in each time zone
 *   pnpm tsx scripts/run-notices.ts --workspace e2e          one workspace
 *   pnpm tsx scripts/run-notices.ts --date 2027-03-01        as if today were that date
 *   pnpm tsx scripts/run-notices.ts --dry-run                print what would happen, change nothing
 *
 * Reads NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY from .env.local. Links in emails use
 * APP_URL, or http://localhost:3000.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { runNoticesJob, summarize } from "../src/server/notices/job";

function parseArgs(argv: string[]) {
  let slug: string | undefined;
  let date: string | undefined;
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--workspace") slug = argv[++i];
    else if (arg === "--date") date = argv[++i];
    else if (arg === "--dry-run") dryRun = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (slug !== undefined && !/^[a-z0-9-]+$/.test(slug)) throw new Error("--workspace takes a workspace slug, such as e2e.");
  if (date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("--date takes a date like 2027-03-01.");
  return { slug, date, dryRun };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const envFile = join(import.meta.dirname, "..", ".env.local");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY must be set.");
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  const runs = await runNoticesJob({ db, baseUrl: process.env.APP_URL ?? "http://localhost:3000", ...args });
  for (const line of summarize(runs)) console.log(line);
  for (const r of runs) {
    for (const a of r.actions) {
      console.log(`  ${a.action === "notice" ? `${a.kind} ${a.milestone}` : a.action}  ${a.title}  (contract ${a.contractId}${a.recipients !== null ? `, ${a.recipients} recipients` : ""})`);
    }
  }
  if (args.dryRun) console.log("Dry run: nothing changed.");
  if (runs.some((r) => !r.ok)) process.exit(1);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
