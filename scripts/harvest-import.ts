/**
 * Imports a Harvest account into one workspace.
 *
 *   pnpm harvest:import --workspace <slug>                         import and commit
 *   pnpm harvest:import --workspace <slug> --dry-run               do the whole import, then roll back
 *   pnpm harvest:import --workspace <slug> --dry-run --reconcile   also compare Harvest with the database
 *   pnpm harvest:import --workspace <slug> --standardize <plan.json>
 *                                     after the import commits, move the workspace onto the standard
 *                                     task list with that plan (see scripts/standardize-tasks.ts)
 *
 * Reads HARVEST_TOKEN, HARVEST_ACCOUNT_ID and DATABASE_URL (a Postgres connection string for a
 * role that bypasses row-level security) from the environment, loading .env.local when present.
 * The import runs on a session-mode connection: IMPORT_DATABASE_URL, or DATABASE_URL with port
 * 6543 changed to 5432. Prints progress per phase, a table of counts and, with --reconcile, the
 * reconciliation; the full list of skipped records goes to a file in the OS temp directory.
 * Exits non-zero on error. Only an owner of the workspace should run it, because it writes cost rates.
 */
import { readFile } from "node:fs/promises";
import type { Plan } from "../src/domain/tasks/plan";
import { harvestCounts, harvestSource } from "../src/server/harvest/client";
import { IMPORT_TABLES, loadHarvest, runImport, type ImportResult } from "../src/server/harvest/import";
import { formatReconciliation } from "../src/server/harvest/reconcile";
import { openImportSession, sessionUrl } from "../src/server/harvest/session";
import { standardizeTasks } from "../src/server/task-standardize";
import { env, loadEnv, writeSkippedFile } from "./_harvest-env";

function parseArgs(argv: string[]) {
  let workspace: string | null = null;
  let dryRun = false;
  let reconcile = false;
  let standardize: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--workspace") workspace = argv[++i] ?? null;
    else if (arg.startsWith("--workspace=")) workspace = arg.slice("--workspace=".length);
    else if (arg === "--dry-run") dryRun = true;
    else if (arg === "--reconcile") reconcile = true;
    else if (arg === "--standardize") standardize = argv[++i] ?? null;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!workspace) throw new Error("Usage: pnpm harvest:import --workspace <slug> [--dry-run] [--reconcile]");
  return { workspace, dryRun, reconcile, standardize };
}

function printCounts(result: ImportResult) {
  const width = Math.max(...IMPORT_TABLES.map((t) => t.length));
  const pad = (s: string | number, n: number) => String(s).padStart(n);
  console.log(`${"table".padEnd(width)}  ${pad("inserted", 8)}  ${pad("updated", 8)}  ${pad("skipped", 8)}`);
  for (const t of IMPORT_TABLES) {
    const c = result.tables[t];
    console.log(`${t.padEnd(width)}  ${pad(c.inserted, 8)}  ${pad(c.updated, 8)}  ${pad(c.skipped, 8)}`);
  }
  console.log("");
  console.log(`Entries skipped in closed months: ${result.skippedLocked}`);
  console.log(`Entries skipped with zero hours: ${result.skippedZeroHours}`);
  console.log(`Entries skipped with a running timer: ${result.skippedRunning}`);
  console.log(`Records skipped for a missing client, project, task or person, or entries over a week: ${result.skippedInvalid}`);
  console.log(`Entries over 24 hours, imported whole: ${result.overOneDay}`);
  console.log(`SQL statements: ${result.statements}; ${result.seconds.toFixed(1)} seconds`);
}

async function main() {
  loadEnv();
  const { workspace, dryRun, reconcile, standardize } = parseArgs(process.argv.slice(2));
  const creds = { token: env("HARVEST_TOKEN"), accountId: env("HARVEST_ACCOUNT_ID") };
  const started = Date.now();
  const log = (line: string) => console.log(line);

  // Read Harvest before opening the transaction, so no transaction waits on the Harvest API.
  const data = await loadHarvest(harvestSource(creds), log);
  const extraCounts = reconcile ? await harvestCounts(creds) : {};

  const session = await openImportSession(sessionUrl(env("DATABASE_URL"), process.env.IMPORT_DATABASE_URL));
  try {
    const rows = await session.db.query("select id from public.workspaces where slug = $1", [workspace]);
    if (rows.length === 0) throw new Error(`No workspace with slug "${workspace}".`);
    const result = await runImport(session.db, rows[0].id as string, data, { dryRun, reconcile, onProgress: log });
    console.log("");
    printCounts(result);
    if (result.reconciliation) {
      for (const line of formatReconciliation(result.reconciliation, { extraCounts })) console.log(line);
    }
    const file = await writeSkippedFile(result.reconciliation?.missing ?? result.skipped);
    console.log(`\nFull list of skipped records: ${file}`);
    console.log(`Total ${((Date.now() - started) / 1000).toFixed(1)} seconds; ${session.statements()} statements on the import connection.`);
    console.log(result.dryRun ? "Dry run: nothing was written." : "Import committed.");
    if (standardize && !result.dryRun) {
      const plan = JSON.parse(await readFile(standardize, "utf8")) as Plan;
      const s = await standardizeTasks(session.db, { workspaceId: rows[0].id as string, plan, dryRun: false, log });
      console.log(`Standard task list applied: ${s.entriesRemapped} entries moved, ${s.tasksArchived} old tasks archived.`);
    }
  } finally {
    await session.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
