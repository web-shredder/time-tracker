import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite, type Transaction } from "@electric-sql/pglite";
import { citext } from "@electric-sql/pglite/contrib/citext";

export type Row = Record<string, unknown>;
type Sql = (query: string, params?: unknown[]) => Promise<Row[]>;

export type TestDb = {
  /** Runs SQL as the superuser. Without params, the query may hold several statements; the last statement's rows are returned. */
  sql: Sql;
  /**
   * Runs fn in a transaction as the authenticated role with request.jwt.claims sub = userId, plus
   * any extra claims (such as amr, the sign-in time). Rolls back if fn throws.
   */
  asUser<T>(userId: string, fn: (sql: Sql) => Promise<T>, claims?: Record<string, unknown>): Promise<T>;
  /** Runs fn in a transaction as the service role (no claims), as the server's service client does. */
  asService<T>(fn: (sql: Sql) => Promise<T>): Promise<T>;
  close(): Promise<void>;
};

export type MakeDbOptions = {
  /** Folder of .sql migrations. Defaults to supabase/migrations. */
  migrationsDir?: string;
};

const SHIM_PATH = fileURLToPath(new URL("./shim.sql", import.meta.url));
const DEFAULT_MIGRATIONS_DIR = fileURLToPath(
  new URL("../../supabase/migrations", import.meta.url),
);

function runner(conn: PGlite | Transaction): Sql {
  return async (query, params) => {
    if (params && params.length > 0) {
      const result = await conn.query<Row>(query, params);
      return result.rows;
    }
    const results = await conn.exec(query);
    return (results.at(-1)?.rows ?? []) as Row[];
  };
}

async function migrationFiles(dir: string): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return names
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => join(dir, name));
}

export async function makeDb(options: MakeDbOptions = {}): Promise<TestDb> {
  const pg = await PGlite.create({ extensions: { citext } });

  await pg.exec(await readFile(SHIM_PATH, "utf8"));
  for (const file of await migrationFiles(
    options.migrationsDir ?? DEFAULT_MIGRATIONS_DIR,
  )) {
    try {
      await pg.exec(await readFile(file, "utf8"));
    } catch (error) {
      throw new Error(`Migration ${file} failed: ${(error as Error).message}`, {
        cause: error,
      });
    }
  }

  return {
    sql: runner(pg),
    asUser(userId, fn, claims) {
      return pg.transaction(async (tx) => {
        await tx.query("select set_config('request.jwt.claims', $1, true)", [
          JSON.stringify({ ...claims, sub: userId, role: "authenticated" }),
        ]);
        await tx.exec("set local role authenticated");
        return fn(runner(tx));
      });
    },
    asService(fn) {
      return pg.transaction(async (tx) => {
        await tx.exec("set local role service_role");
        return fn(runner(tx));
      });
    },
    close: () => pg.close(),
  };
}
