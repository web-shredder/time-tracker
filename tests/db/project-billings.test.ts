// Amounts billed per project per month (migration 0036): owner, admin and a manager of the
// project read; owner and admin write; a workspace sees only its own rows; a row cannot move
// to another workspace or point at another workspace's project; a locked month still takes one.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedTwoWorkspaces, type Fixture, type Role } from "./fixtures";
import { makeDb, type TestDb } from "./harness";

describe("project billings", () => {
  let db: TestDb;
  let f: Fixture;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    // A row on each of A's projects; the manager manages the assigned one only.
    await db.sql(
      `insert into public.project_billings (workspace_id, project_id, month, amount_cents) values
        ($1, $2, '2026-10-01', 300000), ($1, $3, '2026-10-01', 125000)`,
      [f.a.workspaceId, f.a.assignedProjectId, f.a.openProjectId],
    );
  });

  afterEach(async () => {
    await db.close();
  });

  const add = (role: Role, month = "2026-11-01", project = f.a.assignedProjectId, createdBy: string | null = null) =>
    db.asUser(f.a.users[role], (sql) =>
      sql(
        `insert into public.project_billings (workspace_id, project_id, month, amount_cents, note, created_by)
         values ($1, $2, $3, 410000, 'Invoice', $4) returning amount_cents::int as cents`,
        [f.a.workspaceId, project, month, createdBy],
      ),
    );
  const seen = (role: Role) =>
    db.asUser(f.a.users[role], (sql) => sql(`select project_id, amount_cents::int as cents from public.project_billings order by amount_cents`));

  it("lets owners and admins add, change and remove rows", async () => {
    expect(await add("owner", "2026-11-01", f.a.assignedProjectId, f.a.members.owner)).toEqual([{ cents: 410000 }]);
    await add("admin", "2026-12-01");
    const changed = await db.asUser(f.a.users.admin, (sql) =>
      sql(`update public.project_billings set amount_cents = 1, note = 'Credit' where project_id = $1 and month = '2026-12-01' returning note`, [f.a.assignedProjectId]),
    );
    expect(changed).toEqual([{ note: "Credit" }]);
    const removed = await db.asUser(f.a.users.owner, (sql) => sql(`delete from public.project_billings where month = '2026-12-01' returning month`));
    expect(removed).toHaveLength(1);
  });

  it("refuses writes from managers and members", async () => {
    await expect(add("manager")).rejects.toThrow(/row-level security/);
    await expect(add("member")).rejects.toThrow(/row-level security/);
    const changed = await db.asUser(f.a.users.manager, (sql) => sql(`update public.project_billings set amount_cents = 1 returning month`));
    expect(changed).toHaveLength(0);
  });

  it("refuses a created_by that is not the caller", async () => {
    await expect(add("admin", "2026-11-01", f.a.assignedProjectId, f.a.members.owner)).rejects.toThrow(/row-level security/);
  });

  it("shows owner and admin every row, a manager the projects they manage, a member none", async () => {
    expect((await seen("owner")).map((r) => r.cents)).toEqual([125000, 300000]);
    expect((await seen("admin")).map((r) => r.cents)).toEqual([125000, 300000]);
    expect(await seen("manager")).toEqual([{ project_id: f.a.assignedProjectId, cents: 300000 }]);
    expect(await seen("member")).toEqual([]);
  });

  it("keeps workspaces apart", async () => {
    // A's owner cannot read B's row, nor bill B's project from A.
    const rows = await db.asUser(f.a.users.owner, (sql) => sql(`select 1 from public.project_billings where workspace_id = $1`, [f.b.workspaceId]));
    expect(rows).toHaveLength(0);
    await expect(
      db.asUser(f.a.users.owner, (sql) =>
        sql(`insert into public.project_billings (workspace_id, project_id, month, amount_cents) values ($1, $2, '2026-11-01', 1)`, [f.a.workspaceId, f.b.projectId]),
      ),
    ).rejects.toThrow(/foreign key/);
    await expect(
      db.sql(`update public.project_billings set workspace_id = $1 where project_id = $2`, [f.b.workspaceId, f.a.assignedProjectId]),
    ).rejects.toThrow(/cannot move to another workspace/);
  });

  it("takes one row per project and month, on the first of the month", async () => {
    await expect(add("owner", "2026-10-01")).rejects.toThrow(/duplicate key/);
    await expect(add("owner", "2026-11-15")).rejects.toThrow(/check constraint/);
  });

  it("takes a row in a locked month", async () => {
    await db.sql(`insert into public.month_locks (workspace_id, month) values ($1, '2026-11-01')`, [f.a.workspaceId]);
    expect(await add("owner")).toEqual([{ cents: 410000 }]);
  });
});
