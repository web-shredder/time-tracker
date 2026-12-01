// The database session the Harvest import and reconciliation run on, for the CLI scripts.
//
// The import runs one transaction of a few hundred statements. Supabase's transaction-mode
// pooler (port 6543) may drop the server connection mid-transaction, and the postgres client
// then reconnects silently, so a later statement would run outside the transaction. The import
// therefore uses a session-mode connection: Supabase's pooler serves session mode on port 5432
// of the same host. IMPORT_DATABASE_URL overrides the derived URL.
import postgres from "postgres";
import type { ImportDb } from "./import";

/** The session-mode URL: IMPORT_DATABASE_URL, or DATABASE_URL moved from port 6543 to 5432. */
export function sessionUrl(databaseUrl: string, importUrl?: string | null): string {
  if (importUrl) return importUrl;
  const url = new URL(databaseUrl);
  if (url.port === "6543") url.port = "5432";
  return url.toString();
}

export type ImportSession = {
  db: ImportDb;
  /** Statements sent through db. */
  statements(): number;
  close(): Promise<void>;
};

/**
 * Opens one reserved connection with batch-job timeouts. If the connection closes, every later
 * query fails instead of running on a new connection.
 */
export async function openImportSession(url: string): Promise<ImportSession> {
  let closed = false;
  const sql = postgres(url, {
    max: 1,
    prepare: false,
    onnotice: () => {},
    onclose: () => {
      closed = true;
    },
    connection: { application_name: "harvest-import" },
  });
  const conn = await sql.reserve();
  let count = 0;
  const run = async (query: string, params?: unknown[]) => {
    if (closed) throw new Error("The database connection closed during the import; nothing more is sent.");
    count++;
    return [...(await conn.unsafe(query, (params ?? []) as never[]))] as Record<string, unknown>[];
  };
  // A statement may take up to 5 minutes; an open transaction may sit idle for 2 minutes at most,
  // so a stalled run releases its locks; waiting on another session's lock fails after 30 seconds.
  await run("set statement_timeout = '5min'");
  await run("set idle_in_transaction_session_timeout = '2min'");
  await run("set lock_timeout = '30s'");
  const [mode] = await run("show transaction_isolation");
  if (!mode) throw new Error("The session-mode connection did not answer.");
  count = 0;
  return {
    db: { query: run },
    statements: () => count,
    close: async () => {
      conn.release();
      await sql.end();
    },
  };
}
