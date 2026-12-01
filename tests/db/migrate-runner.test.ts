// The migration runner behind `pnpm migrate`, against PGlite: a fresh database gets every file in
// order and a bookkeeping row for each, a second run applies nothing, a dry run changes nothing,
// and a failing file leaves no row behind.
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { citext } from "@electric-sql/pglite/contrib/citext";
import { describe, expect, it } from "vitest";
import { migrate, migrationFilenames, type RunSql } from "@/server/migrations";

const DIR = fileURLToPath(new URL("../../supabase/migrations", import.meta.url));
const SHIM = fileURLToPath(new URL("./shim.sql", import.meta.url));

async function fresh() {
  const pg = await PGlite.create({ extensions: { citext } });
  await pg.exec(await readFile(SHIM, "utf8"));
  const query: RunSql = async <T,>(sql: string) => ((await pg.exec(sql)).at(-1)?.rows ?? []) as T[];
  return { pg, query };
}

describe("migrate", () => {
  it("applies every file once, in order, and records it", async () => {
    const { pg, query } = await fresh();
    const files = migrationFilenames(await readdir(DIR));
    const load = (f: string) => readFile(join(DIR, f), "utf8");

    const dry = await migrate({ query, files, load, dryRun: true });
    expect(dry.applied).toEqual([]);
    expect(dry.pending).toEqual(files);
    expect((await query<{ t: string | null }>("select to_regclass('app.schema_migrations')::text as t"))[0].t).toBeNull();

    const first = await migrate({ query, files, load });
    expect(first.applied).toEqual(files);
    const rows = await query<{ filename: string }>("select filename from app.schema_migrations order by filename");
    expect(rows.map((r) => r.filename)).toEqual(files);
    expect((await query<{ t: string | null }>("select to_regclass('public.time_entries')::text as t"))[0].t).toBe("time_entries");

    const second = await migrate({ query, files, load });
    expect(second.applied).toEqual([]);
    expect(second.pending).toEqual([]);
    await pg.close();
  }, 120_000);

  it("records files up to the baseline without running them", async () => {
    const { pg, query } = await fresh();
    const result = await migrate({ query, files: ["0001_a.sql", "0002_b.sql"], load: async () => "select 1", baseline: "0001", dryRun: false });
    expect(result.baselined).toEqual(["0001_a.sql"]);
    expect(result.applied).toEqual(["0002_b.sql"]);
    await pg.close();
  });

  it("leaves no record when a file fails", async () => {
    const { pg, query } = await fresh();
    await expect(
      migrate({ query, files: ["0001_bad.sql"], load: async () => "create table public.x (id int); select * from missing_table;" }),
    ).rejects.toThrow();
    await pg.exec("rollback");
    expect(await query("select filename from app.schema_migrations")).toEqual([]);
    expect((await query<{ t: string | null }>("select to_regclass('public.x')::text as t"))[0].t).toBeNull();
    await pg.close();
  });

  it("refuses unsafe filenames and baselines", async () => {
    expect(() => migrationFilenames(["0001_ok.sql", "0002 bad'.sql"])).toThrow(/Unexpected migration filename/);
    const { pg, query } = await fresh();
    await expect(migrate({ query, files: [], load: async () => "", baseline: "x'; drop" })).rejects.toThrow(/--baseline/);
    await pg.close();
  });
});
