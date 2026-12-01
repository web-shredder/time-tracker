// Company holidays (migration 0033): every member reads them, owners and admins write them, and
// a workspace sees only its own.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedTwoWorkspaces, type Fixture } from "./fixtures";
import { makeDb, type TestDb } from "./harness";

describe("workspace holidays", () => {
  let db: TestDb;
  let f: Fixture;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    await db.sql(`insert into public.workspace_holidays (workspace_id, holiday_on, name) values ($1, '2026-11-26', 'Thanksgiving Day')`, [f.b.workspaceId]);
  });

  afterEach(async () => {
    await db.close();
  });

  const add = (role: "owner" | "admin" | "manager" | "member", date: string) =>
    db.asUser(f.a.users[role], (sql) =>
      sql(`insert into public.workspace_holidays (workspace_id, holiday_on, name) values ($1, $2, 'Holiday') returning holiday_on`, [f.a.workspaceId, date]),
    );

  it("lets owners and admins add and remove holidays", async () => {
    await add("owner", "2026-12-25");
    await add("admin", "2026-12-24");
    const removed = await db.asUser(f.a.users.admin, (sql) =>
      sql(`delete from public.workspace_holidays where workspace_id = $1 and holiday_on = '2026-12-24' returning name`, [f.a.workspaceId]),
    );
    expect(removed).toHaveLength(1);
  });

  it("refuses managers and members", async () => {
    await expect(add("manager", "2026-12-25")).rejects.toThrow(/row-level security/);
    await expect(add("member", "2026-12-25")).rejects.toThrow(/row-level security/);
  });

  it("shows each member only their workspace's holidays", async () => {
    await add("owner", "2026-12-25");
    const seen = await db.asUser(f.a.users.member, (sql) => sql(`select holiday_on::text as d from public.workspace_holidays`));
    expect(seen).toEqual([{ d: "2026-12-25" }]);
  });

  it("allows one holiday per date", async () => {
    await add("owner", "2026-12-25");
    await expect(add("owner", "2026-12-25")).rejects.toThrow(/duplicate key/);
  });
});
