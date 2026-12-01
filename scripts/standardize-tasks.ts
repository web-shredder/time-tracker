/**
 * Moves a workspace onto the standard task list (src/domain/tasks/standard.ts), or back.
 *
 *   pnpm standardize-tasks --workspace <slug> --plan <file.json>             apply and commit
 *   pnpm standardize-tasks --workspace <slug> --plan <file.json> --dry-run   apply, check, roll back
 *   pnpm standardize-tasks --workspace <slug> --revert [--dry-run]           undo the latest run
 *
 * The plan (see src/domain/tasks/plan.ts) maps each old task name to standard task keys per
 * project kind, with keyword rules for mixed tasks. It names real tasks and projects, so keep it
 * outside the repository.
 *
 * Reads DATABASE_URL from .env.local and runs on a session-mode connection, like the Harvest
 * import. Prints counts and the before and after aggregates (entries, minutes, billable minutes,
 * money and cost row counts). Rates are compared by digest and never printed. Exits non-zero on
 * error, after rolling back.
 */
import { readFile } from "node:fs/promises";
import type { Plan } from "../src/domain/tasks/plan";
import { openImportSession, sessionUrl } from "../src/server/harvest/session";
import {
  revertStandardization,
  standardizeTasks,
  type Aggregates,
} from "../src/server/task-standardize";
import { env, loadEnv } from "./_harvest-env";

function parseArgs(argv: string[]) {
  let workspace: string | null = null;
  let plan: string | null = null;
  let dryRun = false;
  let revert = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--workspace") workspace = argv[++i] ?? null;
    else if (arg === "--plan") plan = argv[++i] ?? null;
    else if (arg === "--dry-run") dryRun = true;
    else if (arg === "--revert") revert = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!workspace || (!revert && !plan)) {
    throw new Error("Usage: pnpm standardize-tasks --workspace <slug> --plan <file.json> [--dry-run] [--revert]");
  }
  return { workspace, plan, dryRun, revert };
}

function printAggregates(before: Aggregates, after: Aggregates) {
  const hours = (m: number) => (m / 60).toFixed(2);
  const rows: [string, string, string][] = [
    ["entries", String(before.entries), String(after.entries)],
    ["hours", hours(before.minutes), hours(after.minutes)],
    ["billable hours", hours(before.billableMinutes), hours(after.billableMinutes)],
    ["money rows", String(before.moneyRows), String(after.moneyRows)],
    ["cost rows", String(before.costRows), String(after.costRows)],
    ["other entry fields", "", before.entriesDigest === after.entriesDigest ? "unchanged" : "CHANGED"],
    ["stored billable rates", "", before.moneyDigest === after.moneyDigest ? "unchanged" : "CHANGED"],
    ["stored cost rates", "", before.costDigest === after.costDigest ? "unchanged" : "CHANGED"],
  ];
  console.log(`${"".padEnd(22)}  ${"before".padStart(12)}  ${"after".padStart(12)}`);
  for (const [label, b, a] of rows) console.log(`${label.padEnd(22)}  ${b.padStart(12)}  ${a.padStart(12)}`);
}

async function main() {
  loadEnv();
  const args = parseArgs(process.argv.slice(2));
  const session = await openImportSession(sessionUrl(env("DATABASE_URL"), process.env.IMPORT_DATABASE_URL));
  try {
    const [ws] = await session.db.query("select id from public.workspaces where slug = $1", [args.workspace]);
    if (!ws) throw new Error(`No workspace has the slug ${args.workspace}.`);
    const log = (line: string) => console.log(line);
    if (args.revert) {
      const r = await revertStandardization(session.db, { workspaceId: ws.id as string, dryRun: args.dryRun, log });
      console.log(`${args.dryRun ? "Dry run, rolled back" : "Reverted"}: run ${r.runId}`);
      console.log(`Entries restored ${r.entriesRestored}, links restored ${r.linksRestored}, tasks restored ${r.tasksRestored}`);
      console.log(`Standard tasks deleted ${r.standardDeleted}, archived because still used ${r.standardArchived}`);
      printAggregates(r.before, r.after);
      return;
    }
    const plan = JSON.parse(await readFile(args.plan!, "utf8")) as Plan;
    const r = await standardizeTasks(session.db, { workspaceId: ws.id as string, plan, dryRun: args.dryRun, log });
    console.log(`${args.dryRun ? "Dry run, rolled back" : "Committed"}: run ${r.runId}`);
    console.log(`Standard tasks created ${r.standardCreated}, reused ${r.standardReused}`);
    console.log(`Entries moved ${r.entriesRemapped} (${(r.minutesRemapped / 60).toFixed(1)} hours)`);
    console.log(`Hours a keyword rule sent away from the old task's default: ${(r.minutesByRule / 60).toFixed(1)}`);
    console.log(`Timers moved ${r.timersRemapped}, projects relinked ${r.projectsRelinked}, old tasks archived ${r.tasksArchived}`);
    console.log("");
    printAggregates(r.before, r.after);
    console.log("");
    const total = Object.values(r.minutesByTask).reduce((a, b) => a + b, 0) || 1;
    for (const [name, m] of Object.entries(r.minutesByTask).sort((a, b) => b[1] - a[1])) {
      console.log(`${name.padEnd(26)} ${(m / 60).toFixed(1).padStart(9)} h ${((100 * m) / total).toFixed(1).padStart(5)}%`);
    }
  } finally {
    await session.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
