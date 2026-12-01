/**
 * Applies supabase/migrations/*.sql to the database in filename order and records each applied
 * file in app.schema_migrations (src/server/migrations.ts).
 *
 *   pnpm migrate                     apply every file not yet recorded
 *   pnpm migrate --baseline 0003     first record files up to 0003 as applied, without running them
 *   pnpm migrate --dry-run           print what would run; changes nothing
 *   pnpm migrate --via database      connect with DATABASE_URL (no Supabase access token needed)
 *   pnpm migrate --via api           go through the Supabase Management API
 *
 * Reads .env.local. Two ways to reach the database:
 *
 * - database: a direct Postgres connection with DATABASE_URL (or MIGRATE_DATABASE_URL). A URL on
 *   Supabase's transaction pooler (port 6543) is moved to the session pooler (port 5432) of the
 *   same host, because the transaction pooler can drop a long transaction.
 * - api: the Supabase Management API with a personal access token, from SUPABASE_ACCESS_TOKEN or
 *   the file named by SUPABASE_ACCESS_TOKEN_FILE (default ~/.supabase/access-token). The project
 *   ref comes from NEXT_PUBLIC_SUPABASE_URL.
 *
 * Without --via: api when a token is available, otherwise database.
 */
import { existsSync, readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { migrate, migrationFilenames, type RunSql } from "../src/server/migrations";
import { sessionUrl } from "../src/server/harvest/session";

const ROOT = join(import.meta.dirname, "..");
const MIGRATIONS_DIR = join(ROOT, "supabase", "migrations");

type Via = "api" | "database";

function parseArgs(argv: string[]) {
  let baseline: string | null = null;
  let dryRun = false;
  let via: Via | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--baseline") baseline = argv[++i] ?? null;
    else if (arg.startsWith("--baseline=")) baseline = arg.slice("--baseline=".length);
    else if (arg === "--dry-run") dryRun = true;
    else if (arg === "--via" || arg.startsWith("--via=")) {
      const v = arg === "--via" ? argv[++i] : arg.slice("--via=".length);
      if (v !== "api" && v !== "database") throw new Error("--via takes api or database.");
      via = v;
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  return { baseline, dryRun, via };
}

function accessToken(): string | null {
  const fromEnv = process.env.SUPABASE_ACCESS_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  const file = process.env.SUPABASE_ACCESS_TOKEN_FILE?.trim() || join(homedir(), ".supabase", "access-token");
  if (!existsSync(file)) return null;
  return readFileSync(file, "utf8").trim() || null;
}

function apiRunner(token: string): RunSql {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url) throw new Error("NEXT_PUBLIC_SUPABASE_URL is not set.");
  const ref = new URL(url).hostname.split(".")[0];
  return async <T,>(sql: string): Promise<T[]> => {
    const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query: sql }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Management API ${res.status}: ${text}`);
    return text ? (JSON.parse(text) as T[]) : [];
  };
}

async function main() {
  const { baseline, dryRun, via: asked } = parseArgs(process.argv.slice(2));
  const envFile = join(ROOT, ".env.local");
  if (existsSync(envFile)) process.loadEnvFile(envFile);

  const token = asked === "database" ? null : accessToken();
  const via: Via = asked ?? (token ? "api" : "database");
  if (via === "api" && !token) {
    throw new Error("No Supabase access token: set SUPABASE_ACCESS_TOKEN or SUPABASE_ACCESS_TOKEN_FILE, or run with --via database.");
  }

  let close = async () => {};
  let query: RunSql;
  if (via === "api") {
    query = apiRunner(token!);
  } else {
    const raw = process.env.MIGRATE_DATABASE_URL || process.env.DATABASE_URL;
    if (!raw) throw new Error("DATABASE_URL is not set. Add it to .env.local, or use --via api with an access token.");
    const sql = postgres(sessionUrl(raw, process.env.MIGRATE_DATABASE_URL), { prepare: false, max: 1, onnotice: () => {} });
    close = () => sql.end();
    // No parameters, so postgres.js uses the simple query protocol and a file may hold many statements.
    query = async <T,>(text: string) => (await sql.unsafe(text)) as unknown as T[];
  }

  try {
    const files = migrationFilenames(await readdir(MIGRATIONS_DIR));
    console.log(`Migrating through the ${via === "api" ? "Supabase Management API" : "database connection"}.`);
    await migrate({
      query,
      files,
      load: (f) => readFile(join(MIGRATIONS_DIR, f), "utf8"),
      baseline,
      dryRun,
      log: (line) => console.log(line),
    });
  } finally {
    await close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
