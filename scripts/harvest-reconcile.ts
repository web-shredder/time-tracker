/**
 * Compares a Harvest account with what one workspace holds, without writing anything.
 *
 *   pnpm harvest:reconcile --workspace <slug>
 *
 * Reads the same environment as harvest-import.ts. Prints record counts, hours all time, per
 * year, per client (top 15) and per person on both sides, in minutes, with the rounding
 * difference separate from missing records, and writes every missing record with its reason to
 * a file in the OS temp directory.
 */
import { harvestCounts, harvestSource } from "../src/server/harvest/client";
import { loadHarvest } from "../src/server/harvest/import";
import { formatReconciliation, reconcile } from "../src/server/harvest/reconcile";
import { openImportSession, sessionUrl } from "../src/server/harvest/session";
import { env, loadEnv, writeSkippedFile } from "./_harvest-env";

function parseArgs(argv: string[]) {
  let workspace: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--workspace") workspace = argv[++i] ?? null;
    else if (arg.startsWith("--workspace=")) workspace = arg.slice("--workspace=".length);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!workspace) throw new Error("Usage: pnpm harvest:reconcile --workspace <slug>");
  return { workspace };
}

async function main() {
  loadEnv();
  const { workspace } = parseArgs(process.argv.slice(2));
  const creds = { token: env("HARVEST_TOKEN"), accountId: env("HARVEST_ACCOUNT_ID") };
  const data = await loadHarvest(harvestSource(creds), (line) => console.log(line));
  const extraCounts = await harvestCounts(creds);
  const session = await openImportSession(sessionUrl(env("DATABASE_URL"), process.env.IMPORT_DATABASE_URL));
  try {
    await session.db.query("begin read only");
    const rows = await session.db.query("select id from public.workspaces where slug = $1", [workspace]);
    if (rows.length === 0) throw new Error(`No workspace with slug "${workspace}".`);
    const rec = await reconcile(session.db, rows[0].id as string, data);
    await session.db.query("rollback");
    for (const line of formatReconciliation(rec, { extraCounts })) console.log(line);
    console.log(`\nFull list of missing records: ${await writeSkippedFile(rec.missing)}`);
  } finally {
    await session.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
