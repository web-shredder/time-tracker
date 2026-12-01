// Applies supabase/migrations/*.sql in filename order and records each applied file in
// app.schema_migrations. Used by scripts/migrate.ts with one of two connections: the Supabase
// Management API (a personal access token) or a direct Postgres connection (DATABASE_URL).
//
// This module has no "server-only" import so the migrate script can run it under plain tsx.

/** Runs SQL that may hold several statements and returns the last statement's rows. */
export type RunSql = <T = Record<string, unknown>>(sql: string) => Promise<T[]>;

export type MigrateOptions = {
  query: RunSql;
  /** Migration filenames, already sorted, with their SQL loaded on demand. */
  files: string[];
  load: (filename: string) => Promise<string>;
  /** Record files up to this name or prefix as applied without running them. */
  baseline?: string | null;
  dryRun?: boolean;
  log?: (line: string) => void;
};

export type MigrateResult = { applied: string[]; baselined: string[]; pending: string[] };

const FILENAME = /^[0-9A-Za-z_.-]+\.sql$/;

/** Sorted .sql filenames; throws on a name that could break the bookkeeping SQL. */
export function migrationFilenames(names: string[]): string[] {
  const files = names.filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    if (!FILENAME.test(f)) throw new Error(`Unexpected migration filename: ${f}`);
  }
  return files;
}

export async function migrate(opts: MigrateOptions): Promise<MigrateResult> {
  const { query, files, load, baseline = null, dryRun = false } = opts;
  const log = opts.log ?? (() => {});
  if (baseline !== null && !/^[0-9A-Za-z_.-]+$/.test(baseline)) {
    throw new Error("--baseline takes a migration filename or its prefix, such as 0003.");
  }
  migrationFilenames(files);

  // A dry run changes nothing, so it reads the bookkeeping table only when it already exists.
  const [{ present }] = await query<{ present: boolean }>("select to_regclass('app.schema_migrations') is not null as present");
  if (!present && !dryRun) {
    await query(`
      create schema if not exists app;
      create table if not exists app.schema_migrations (
        filename text primary key,
        applied_at timestamptz default now()
      );
      revoke all on app.schema_migrations from public;
    `);
    // Supabase's API roles; absent on a plain Postgres database.
    await query(`
      do $$ begin
        if exists (select 1 from pg_roles where rolname = 'anon') then
          revoke all on app.schema_migrations from anon, authenticated;
        end if;
      end $$;
    `);
  }

  const applied = new Set(
    present || !dryRun ? (await query<{ filename: string }>("select filename from app.schema_migrations")).map((r) => r.filename) : [],
  );

  const baselined: string[] = [];
  if (baseline) {
    const upTo = files.filter((f) => f.slice(0, baseline.length) <= baseline);
    if (upTo.length === 0) throw new Error(`No migration matches --baseline ${baseline}.`);
    for (const f of upTo) {
      if (applied.has(f)) continue;
      log(`baseline  ${f} (recorded, not run)`);
      if (!dryRun) await query(`insert into app.schema_migrations (filename) values ('${f}') on conflict do nothing`);
      applied.add(f);
      baselined.push(f);
    }
  }

  const pending = files.filter((f) => !applied.has(f));
  if (pending.length === 0) {
    log("Database is up to date.");
    return { applied: [], baselined, pending };
  }

  const done: string[] = [];
  for (const f of pending) {
    log(`${dryRun ? "would apply" : "apply"}  ${f}`);
    if (dryRun) continue;
    const sql = await load(f);
    await query(`begin;\n${sql}\n;\ninsert into app.schema_migrations (filename) values ('${f}');\ncommit;`);
    done.push(f);
  }
  log(dryRun ? "Dry run: nothing changed." : `Applied ${done.length} migration(s).`);
  return { applied: done, baselined, pending };
}
