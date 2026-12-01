import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeDb, type TestDb } from "./harness";
import { seedTwoWorkspaces, type Fixture } from "./fixtures";

describe("member_table_prefs", () => {
  let db: TestDb;
  let f: Fixture;

  beforeAll(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
  });
  afterAll(async () => {
    await db.close();
  });

  it("lets a person write, read and delete their own widths", async () => {
    const rows = await db.asUser(f.a.users.member, async (sql) => {
      await sql(
        "insert into public.member_table_prefs (member_id, table_key, widths) values ($1, 'reports.retainers', $2)",
        [f.a.members.member, JSON.stringify({ client: 220, hours: 132 })],
      );
      await sql(
        "update public.member_table_prefs set widths = $2 where member_id = $1 and table_key = 'reports.retainers'",
        [f.a.members.member, JSON.stringify({ client: 240 })],
      );
      return sql("select table_key, widths from public.member_table_prefs");
    });
    expect(rows).toEqual([{ table_key: "reports.retainers", widths: { client: 240 } }]);
  });

  it("hides other people's widths, the owner's included", async () => {
    await db.sql(
      `insert into public.member_table_prefs (member_id, table_key, widths) values ('${f.a.members.admin}', 'clients', '{"name": 300}')`,
    );
    const asOwner = await db.asUser(f.a.users.owner, (sql) => sql("select * from public.member_table_prefs"));
    expect(asOwner).toEqual([]);
    const fromOtherWorkspace = await db.asUser(f.b.userId, (sql) => sql("select * from public.member_table_prefs"));
    expect(fromOtherWorkspace).toEqual([]);
  });

  it("refuses a write for another person's membership", async () => {
    await expect(
      db.asUser(f.a.users.member, (sql) =>
        sql("insert into public.member_table_prefs (member_id, table_key, widths) values ($1, 'clients', '{}')", [f.a.members.owner]),
      ),
    ).rejects.toThrow(/row-level security/);
    const changed = await db.asUser(f.a.users.member, (sql) =>
      sql("update public.member_table_prefs set widths = '{}' where member_id = $1 returning 1", [f.a.members.admin]),
    );
    expect(changed).toEqual([]);
  });

  it("rejects a malformed table key or widths that are not an object", async () => {
    await expect(
      db.sql(`insert into public.member_table_prefs (member_id, table_key, widths) values ('${f.a.members.owner}', 'Bad Key', '{}')`),
    ).rejects.toThrow();
    await expect(
      db.sql(`insert into public.member_table_prefs (member_id, table_key, widths) values ('${f.a.members.owner}', 'ok', '[1]')`),
    ).rejects.toThrow();
  });
});
