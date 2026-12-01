// Migration 0048: the billable flag of a time entry follows the project's task setting; only an
// owner, an admin, the project's manager or server code may set it explicitly.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeDb, type TestDb } from "./harness";
import { seedTwoWorkspaces, type Fixture, type Role } from "./fixtures";

describe("time entry billable flag", () => {
  let db: TestDb;
  let f: Fixture;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
  });

  afterEach(async () => {
    await db.close();
  });

  // Task 1 is billable on the assigned project, task 2 is not. The member and the manager (is_manager) are assigned.
  const add = (role: Role, billable: boolean | null, task = 0) =>
    db.asUser(f.a.users[role], async (sql) => {
      const rows = await sql(
        `insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes, note, billable)
         values ($1, $2, $3, $4, '2026-11-10', 60, 'x', $5) returning id`,
        [f.a.workspaceId, f.a.members[role], f.a.assignedProjectId, f.a.taskIds[task], billable],
      );
      return rows[0].id as string;
    });
  const billableOf = async (id: string) => (await db.sql("select billable from public.time_entries where id = $1", [id]))[0].billable;
  const update = (role: Role, id: string, set: string, params: unknown[] = []) =>
    db.asUser(f.a.users[role], (sql) => sql(`update public.time_entries set ${set} where id = $1`, [id, ...params]));

  it("fills billable from the task and ignores a member's own value on insert", async () => {
    expect(await billableOf(await add("member", null, 0))).toBe(true);
    expect(await billableOf(await add("member", null, 1))).toBe(false);
    expect(await billableOf(await add("member", false, 0))).toBe(true);
    expect(await billableOf(await add("member", true, 1))).toBe(false);
  });

  it("keeps an explicit value from owner, admin and the project's manager", async () => {
    for (const role of ["owner", "admin", "manager"] as Role[]) {
      expect(await billableOf(await add(role, false, 0))).toBe(false);
      expect(await billableOf(await add(role, true, 1))).toBe(true);
    }
  });

  it("does not let a member flip the flag of an entry", async () => {
    const id = await add("member", null, 0);
    await update("member", id, "billable = false");
    expect(await billableOf(id)).toBe(true);
    await update("member", id, "billable = false, note = 'changed'");
    expect(await billableOf(id)).toBe(true);
  });

  it("lets owner, admin and the project's manager change the flag of someone's entry", async () => {
    const id = await add("member", null, 0);
    await update("manager", id, "billable = false");
    expect(await billableOf(id)).toBe(false);
    await update("admin", id, "billable = true");
    expect(await billableOf(id)).toBe(true);
    await update("owner", id, "billable = false");
    expect(await billableOf(id)).toBe(false);
  });

  it("does not let a manager set the flag on a project they do not manage", async () => {
    const [{ id }] = await db.asUser(f.a.users.manager, (sql) =>
      sql(
        `insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes, note, billable)
         values ($1, $2, $3, $4, '2026-11-10', 60, 'x', false) returning id`,
        [f.a.workspaceId, f.a.members.manager, f.a.openProjectId, f.a.taskIds[0]],
      ),
    );
    expect(await billableOf(id as string)).toBe(true);
  });

  it("follows the new task when the task changes, unless a trusted role sets the flag in the same change", async () => {
    const id = await add("member", null, 0);
    await update("member", id, "task_id = $2", [f.a.taskIds[1]]);
    expect(await billableOf(id)).toBe(false);
    await update("member", id, "task_id = $2, billable = false", [f.a.taskIds[0]]);
    expect(await billableOf(id)).toBe(true);
    // Billable on task 1. An admin flips it and moves it in one change: the new value is kept,
    // although task 2 is not billable.
    await update("admin", id, "billable = false");
    await update("admin", id, "task_id = $2, billable = true", [f.a.taskIds[1]]);
    expect(await billableOf(id)).toBe(true);
  });

  it("keeps a value set by server code without a session", async () => {
    const [{ id }] = await db.sql(
      `insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes, note, billable)
       values ($1, $2, $3, $4, '2026-11-10', 60, 'x', false) returning id`,
      [f.a.workspaceId, f.a.members.member, f.a.assignedProjectId, f.a.taskIds[0]],
    );
    expect(await billableOf(id as string)).toBe(false);
  });

  it("keeps the flag during the task remap", async () => {
    const id = await add("admin", false, 0);
    await db.sql(
      `select set_config('app.task_remap', 'on', false);
       update public.time_entries set task_id = '${f.a.taskIds[1]}' where id = '${id}';
       select set_config('app.task_remap', '', false);`,
    );
    expect(await billableOf(id)).toBe(false);
  });
});
