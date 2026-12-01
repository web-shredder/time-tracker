// The SQL updateTimer and undoTimerStop send, run as the person: row-level security on timers
// (0002) is what keeps a person to their own timer and to projects they can log to.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeDb, type TestDb } from "./harness";
import { seedTwoWorkspaces, type Fixture } from "./fixtures";

describe("timer update and undo in SQL", () => {
  let db: TestDb;
  let f: Fixture;
  let closedProjectId: string;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    closedProjectId = randomUUID();
    await db.sql(`
      insert into public.projects (id, workspace_id, client_id, name, type, open_to_all)
        values ('${closedProjectId}', '${f.a.workspaceId}', '${f.a.clientId}', 'A closed', 'hourly', false);
      insert into public.project_tasks (project_id, task_id, workspace_id, billable)
        values ('${closedProjectId}', '${f.a.taskIds[0]}', '${f.a.workspaceId}', true);
      insert into public.timers (member_id, workspace_id, project_id, task_id, note, started_at)
        values ('${f.a.members.member}', '${f.a.workspaceId}', '${f.a.assignedProjectId}', '${f.a.taskIds[0]}', '', '2026-11-30T15:00:00Z');
    `);
  });

  afterEach(async () => {
    await db.close();
  });

  const update = (projectId: string, member = f.a.members.member) =>
    db.asUser(f.a.users.member, (sql) =>
      sql(
        "update public.timers set project_id = $1, task_id = $2, note = 'Draft' where workspace_id = $3 and member_id = $4 and started_at = '2026-11-30T15:00:00Z' returning member_id",
        [projectId, f.a.taskIds[1], f.a.workspaceId, member],
      ),
    );

  it("changes the person's own running timer and keeps its start", async () => {
    expect(await update(f.a.openProjectId)).toHaveLength(1);
    const [row] = await db.sql(`select project_id, task_id, note, started_at from public.timers where member_id = '${f.a.members.member}'`);
    expect(row).toMatchObject({ project_id: f.a.openProjectId, task_id: f.a.taskIds[1], note: "Draft" });
    expect(new Date(row.started_at as string).toISOString()).toBe("2026-11-30T15:00:00.000Z");
  });

  it("refuses a project the person cannot log to", async () => {
    await expect(update(closedProjectId)).rejects.toThrow(/row-level security/);
  });

  it("changes nothing on another person's timer", async () => {
    await db.sql(`
      insert into public.timers (member_id, workspace_id, project_id, task_id, started_at)
        values ('${f.a.members.admin}', '${f.a.workspaceId}', '${f.a.openProjectId}', '${f.a.taskIds[0]}', '2026-11-30T15:00:00Z');
    `);
    expect(await update(f.a.openProjectId, f.a.members.admin)).toEqual([]);
  });

  it("lets Undo restore a timer with its original start", async () => {
    await db.sql(`delete from public.timers where member_id = '${f.a.members.member}'`);
    await db.asUser(f.a.users.member, (sql) =>
      sql(
        "insert into public.timers (member_id, workspace_id, project_id, task_id, note, started_at) values ($1, $2, $3, $4, '', '2026-11-30T14:00:00Z')",
        [f.a.members.member, f.a.workspaceId, f.a.assignedProjectId, f.a.taskIds[0]],
      ),
    );
    const [row] = await db.sql(`select started_at from public.timers where member_id = '${f.a.members.member}'`);
    expect(new Date(row.started_at as string).toISOString()).toBe("2026-11-30T14:00:00.000Z");
  });
});
