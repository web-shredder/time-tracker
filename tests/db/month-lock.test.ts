import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeDb, type TestDb } from "./harness";
import { insertEntry, seedTwoWorkspaces, type Fixture } from "./fixtures";

const LOCKED = /month_locked/;

describe("month lock", () => {
  let db: TestDb;
  let f: Fixture;
  let ws: string;
  let member: string;
  let janEntry: string;
  let febEntry: string;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    ws = f.a.workspaceId;
    member = f.a.members.member;
    await db.sql(
      `insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from)
       values ('${ws}', '${member}', 'billable', 12000, '2026-01-01'),
              ('${ws}', '${member}', 'cost', 6000, '2026-01-01')`,
    );
    const base = { workspaceId: ws, memberId: member, projectId: f.a.assignedProjectId, taskId: f.a.taskIds[0] };
    janEntry = await insertEntry(db, { ...base, date: "2026-01-15" });
    febEntry = await insertEntry(db, { ...base, date: "2026-02-10" });
    await db.sql(
      `insert into public.month_locks (workspace_id, month, locked_by, locked_at)
       values ('${ws}', '2026-01-01', '${f.a.members.admin}', now())`,
    );
  });

  afterEach(async () => {
    await db.close();
  });

  const asMember = (query: string, params: unknown[]) =>
    db.asUser(f.a.users.member, (sql) => sql(query, params));

  it("refuses an insert in a locked month", async () => {
    await expect(
      asMember(
        `insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes, note)
         values ($1, $2, $3, $4, '2026-01-31', 30, 'x')`,
        [ws, member, f.a.assignedProjectId, f.a.taskIds[0]],
      ),
    ).rejects.toThrow(LOCKED);
  });

  it("refuses an update inside a locked month", async () => {
    await expect(
      asMember("update public.time_entries set minutes = 90 where id = $1", [janEntry]),
    ).rejects.toThrow(LOCKED);
  });

  it("refuses moving an entry into a locked month", async () => {
    await expect(
      asMember("update public.time_entries set entry_date = '2026-01-20' where id = $1", [febEntry]),
    ).rejects.toThrow(LOCKED);
  });

  it("refuses moving an entry out of a locked month", async () => {
    await expect(
      asMember("update public.time_entries set entry_date = '2026-02-20' where id = $1", [janEntry]),
    ).rejects.toThrow(LOCKED);
  });

  it("refuses a delete in a locked month", async () => {
    await expect(
      asMember("delete from public.time_entries where id = $1", [janEntry]),
    ).rejects.toThrow(LOCKED);
  });

  it("refuses an owner too, and carries the user-facing detail", async () => {
    await expect(
      db.asUser(f.a.users.owner, (sql) =>
        sql("delete from public.time_entries where id = $1", [janEntry]),
      ),
    ).rejects.toMatchObject({ message: "month_locked", detail: "This month is closed." });
  });

  it("allows writes in an unlocked month", async () => {
    await asMember("update public.time_entries set minutes = 90 where id = $1", [febEntry]);
    const rows = await db.sql("select minutes from public.time_entries where id = $1", [febEntry]);
    expect(rows[0].minutes).toBe(90);
  });

  it("does not lock the same month in another workspace", async () => {
    await insertEntry(db, {
      workspaceId: f.b.workspaceId,
      memberId: f.b.memberId,
      projectId: f.b.projectId,
      taskId: f.b.taskId,
      date: "2026-01-15",
    });
  });

  it("a rate change leaves money in a locked month unchanged and updates an unlocked month", async () => {
    await db.sql(
      `insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from)
       values ('${ws}', '${member}', 'billable', 20000, '2026-01-01')
       on conflict (member_id, kind, effective_from) do update set cents = excluded.cents`,
    );
    await db.sql(
      `update public.member_rates set cents = 9000 where member_id = '${member}' and kind = 'cost'`,
    );
    const rows = await db.sql(
      `select entry_id, m.billable_rate_cents, c.cost_rate_cents
       from public.time_entry_money m join public.time_entry_costs c using (entry_id)
       where entry_id = any($1)`,
      [[janEntry, febEntry]],
    );
    const byId = Object.fromEntries(rows.map((r) => [r.entry_id, r]));
    expect(byId[janEntry]).toMatchObject({ billable_rate_cents: 12000, cost_rate_cents: 6000 });
    expect(byId[febEntry]).toMatchObject({ billable_rate_cents: 20000, cost_rate_cents: 9000 });
  });

  it("a project rate change also skips locked months", async () => {
    await db.sql(
      `insert into public.project_rates (project_id, workspace_id, rate_cents)
       values ('${f.a.assignedProjectId}', '${ws}', 13000)`,
    );
    const rows = await db.sql(
      "select entry_id, billable_rate_cents from public.time_entry_money where entry_id = any($1)",
      [[janEntry, febEntry]],
    );
    const byId = Object.fromEntries(rows.map((r) => [r.entry_id, r.billable_rate_cents]));
    expect(byId[janEntry]).toBe(12000);
    expect(byId[febEntry]).toBe(13000);
  });
});
