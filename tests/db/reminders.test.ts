// Timesheet reminders (migration 0044): workspace settings through workspaces_update (owner and
// admin), each person's own switch in member_prefs, and reminder_sends, written only by the job.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedTwoWorkspaces, type Fixture } from "./fixtures";
import { makeDb, type TestDb } from "./harness";

describe("timesheet reminders", () => {
  let db: TestDb;
  let f: Fixture;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    await db.sql(
      `insert into public.reminder_sends (workspace_id, member_id, week_start, status, idempotency_key, logged_minutes, capacity_minutes)
       values ($1, $2, '2026-11-30', 'sent', 'k1', 600, 2400), ($1, $3, '2026-11-30', 'sent', 'k2', 600, 2400)`,
      [f.a.workspaceId, f.a.members.member, f.a.members.manager],
    );
  });

  afterEach(async () => {
    await db.close();
  });

  const read = (userId: string) => db.asUser(userId, (sql) => sql("select idempotency_key as k from public.reminder_sends order by 1"));

  it("defaults to off on Fridays at 15:00 with a 10 percent threshold", async () => {
    expect(await db.sql("select reminder_enabled, reminder_weekday, reminder_hour, reminder_threshold_percent from public.workspaces where id = $1", [f.a.workspaceId])).toEqual([
      { reminder_enabled: false, reminder_weekday: 5, reminder_hour: 15, reminder_threshold_percent: 10 },
    ]);
  });

  it("lets owners and admins change the settings, not managers", async () => {
    await db.asUser(f.a.users.admin, (sql) => sql("update public.workspaces set reminder_enabled = true where id = $1", [f.a.workspaceId]));
    const n = await db.asUser(f.a.users.manager, (sql) => sql("update public.workspaces set reminder_hour = 9 where id = $1 returning id", [f.a.workspaceId]));
    expect(n).toEqual([]);
    expect(await db.sql("select reminder_enabled, reminder_hour from public.workspaces where id = $1", [f.a.workspaceId])).toEqual([{ reminder_enabled: true, reminder_hour: 15 }]);
  });

  it("shows each person their own sends, and owners and admins all of the workspace's", async () => {
    expect(await read(f.a.users.member)).toEqual([{ k: "k1" }]);
    expect(await read(f.a.users.manager)).toEqual([{ k: "k2" }]);
    expect(await read(f.a.users.owner)).toEqual([{ k: "k1" }, { k: "k2" }]);
    expect(await read(f.b.userId)).toEqual([]);
  });

  it("refuses writes from signed-in roles and a second row for the same person and week", async () => {
    await expect(db.asUser(f.a.users.owner, (sql) => sql("update public.reminder_sends set status = 'failed'"))).rejects.toThrow(/permission denied/);
    await expect(
      db.sql(`insert into public.reminder_sends (workspace_id, member_id, week_start, status, idempotency_key, logged_minutes, capacity_minutes) values ($1, $2, '2026-11-30', 'sending', 'k3', 0, 0)`, [
        f.a.workspaceId,
        f.a.members.member,
      ]),
    ).rejects.toThrow(/duplicate key/);
  });

  it("lets a person turn off only their own reminder", async () => {
    await db.asUser(f.a.users.member, (sql) => sql("insert into public.member_prefs (member_id, reminder_off) values ($1, true)", [f.a.members.member]));
    await expect(db.asUser(f.a.users.member, (sql) => sql("insert into public.member_prefs (member_id, reminder_off) values ($1, true)", [f.a.members.manager]))).rejects.toThrow();
    expect(await db.sql("select member_id, reminder_off from public.member_prefs")).toEqual([{ member_id: f.a.members.member, reminder_off: true }]);
  });
});
