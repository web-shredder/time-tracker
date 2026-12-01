import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeDb } from "./harness";

describe("makeDb migrations", () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "tt-migrations-"));
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("works with an empty migrations folder", async () => {
    const db = await makeDb({ migrationsDir: dir });
    const rows = await db.sql("select 1 as one");
    expect(rows).toEqual([{ one: 1 }]);
    await db.close();
  });

  it("applies migration files in filename order and skips other files", async () => {
    await writeFile(join(dir, "20261202_second.sql"), "insert into public.m values ('second');");
    await writeFile(join(dir, "20261201_first.sql"), "create table public.m (v text); insert into public.m values ('first');");
    await writeFile(join(dir, ".gitkeep"), "");
    const db = await makeDb({ migrationsDir: dir });
    const rows = await db.sql("select v from public.m");
    expect(rows.map((r) => r.v)).toEqual(["first", "second"]);
    await db.close();
  });
});
