import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeDb, type TestDb } from "./harness";
import { seedTwoWorkspaces, type Fixture } from "./fixtures";

describe("member_prefs", () => {
  let db: TestDb;
  let f: Fixture;

  beforeAll(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
  });
  afterAll(async () => {
    await db.close();
  });

  it("lets a person turn the timer window setting on and off for themselves", async () => {
    const rows = await db.asUser(f.a.users.member, async (sql) => {
      await sql("insert into public.member_prefs (member_id, timer_window_auto) values ($1, true)", [f.a.members.member]);
      await sql(
        "insert into public.member_prefs (member_id, timer_window_auto) values ($1, false) on conflict (member_id) do update set timer_window_auto = excluded.timer_window_auto",
        [f.a.members.member],
      );
      return sql("select member_id, timer_window_auto from public.member_prefs");
    });
    expect(rows).toEqual([{ member_id: f.a.members.member, timer_window_auto: false }]);
  });

  it("defaults to off", async () => {
    const rows = await db.asUser(f.a.users.manager, async (sql) => {
      await sql("insert into public.member_prefs (member_id) values ($1)", [f.a.members.manager]);
      return sql("select timer_window_auto from public.member_prefs");
    });
    expect(rows).toEqual([{ timer_window_auto: false }]);
  });

  it("hides other people's settings, the owner's included", async () => {
    await db.sql(`insert into public.member_prefs (member_id, timer_window_auto) values ('${f.a.members.admin}', true)`);
    expect(await db.asUser(f.a.users.owner, (sql) => sql("select * from public.member_prefs"))).toEqual([]);
    expect(await db.asUser(f.b.userId, (sql) => sql("select * from public.member_prefs"))).toEqual([]);
  });

  it("refuses a write for another person's membership", async () => {
    await expect(
      db.asUser(f.a.users.member, (sql) =>
        sql("insert into public.member_prefs (member_id, timer_window_auto) values ($1, true)", [f.a.members.owner]),
      ),
    ).rejects.toThrow(/row-level security/);
    const changed = await db.asUser(f.a.users.member, (sql) =>
      sql("update public.member_prefs set timer_window_auto = false where member_id = $1 returning 1", [f.a.members.admin]),
    );
    expect(changed).toEqual([]);
    const removed = await db.asUser(f.a.users.member, (sql) =>
      sql("delete from public.member_prefs where member_id = $1 returning 1", [f.a.members.admin]),
    );
    expect(removed).toEqual([]);
  });

  it("refuses anonymous reads", async () => {
    await expect(db.sql("set role anon; select * from public.member_prefs")).rejects.toThrow(/permission denied/);
    await db.sql("reset role");
  });
});
