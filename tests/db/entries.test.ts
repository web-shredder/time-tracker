// SQL-level rules behind the Time screen's server actions (src/server/entries.ts): the actions
// pass the person's writes straight to the database, so these rules are what refuses them.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { planCopy } from "../../src/domain/copy";
import { makeDb, type TestDb } from "./harness";
import { insertEntry, seedTwoWorkspaces, type Fixture } from "./fixtures";

const RLS = /row-level security/;
const LOCKED = /month_locked/;

describe("time entry writes", () => {
  let db: TestDb;
  let f: Fixture;
  let ws: string;
  let member: string;
  let closedProject: string;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    ws = f.a.workspaceId;
    member = f.a.members.member;
    // A project that is neither open to all nor assigned to the member.
    const rows = await db.sql(
      `insert into public.projects (workspace_id, client_id, name, type, open_to_all)
       values ($1, $2, 'A closed', 'hourly', false) returning id`,
      [ws, f.a.clientId],
    );
    closedProject = rows[0].id as string;
    await db.sql(
      `insert into public.project_tasks (project_id, task_id, workspace_id) values ($1, $2, $3)`,
      [closedProject, f.a.taskIds[0], ws],
    );
    await db.sql(
      `insert into public.month_locks (workspace_id, month, locked_by) values ($1, '2026-10-01', $2)`,
      [ws, f.a.members.admin],
    );
  });

  afterEach(async () => {
    await db.close();
  });

  const asMember = <T>(fn: (sql: (q: string, p?: unknown[]) => Promise<Record<string, unknown>[]>) => Promise<T>) =>
    db.asUser(f.a.users.member, fn);

  const insertSql = `insert into public.time_entries
    (workspace_id, member_id, project_id, task_id, entry_date, minutes, note)
    values ($1, $2, $3, $4, $5, $6, $7) returning id`;

  it("lets a member log to an assigned project and to an open project", async () => {
    await asMember(async (sql) => {
      await sql(insertSql, [ws, member, f.a.assignedProjectId, f.a.taskIds[0], "2026-11-30", 60, "x"]);
      await sql(insertSql, [ws, member, f.a.openProjectId, f.a.taskIds[0], "2026-11-30", 30, "y"]);
    });
    const rows = await db.sql(`select count(*)::int as n from public.time_entries where member_id = $1`, [member]);
    expect(rows[0].n).toBe(2);
  });

  it("refuses a member writing to a project they are not assigned to", async () => {
    await expect(
      asMember((sql) => sql(insertSql, [ws, member, closedProject, f.a.taskIds[0], "2026-11-30", 60, "x"])),
    ).rejects.toThrow(RLS);
  });

  it("refuses a member moving their entry onto a project they are not assigned to", async () => {
    const id = await insertEntry(db, {
      workspaceId: ws,
      memberId: member,
      projectId: f.a.assignedProjectId,
      taskId: f.a.taskIds[0],
      date: "2026-11-30",
    });
    await expect(
      asMember((sql) => sql(`update public.time_entries set project_id = $1 where id = $2`, [closedProject, id])),
    ).rejects.toThrow(RLS);
  });

  it("refuses a member writing time for another person", async () => {
    await expect(
      asMember((sql) =>
        sql(insertSql, [ws, f.a.members.admin, f.a.openProjectId, f.a.taskIds[0], "2026-11-30", 60, "x"]),
      ),
    ).rejects.toThrow(RLS);
  });

  it("refuses a forged workspace_id on insert", async () => {
    await expect(
      asMember((sql) =>
        sql(insertSql, [f.b.workspaceId, member, f.a.openProjectId, f.a.taskIds[0], "2026-11-30", 60, "x"]),
      ),
    ).rejects.toThrow();
    const rows = await db.sql(`select count(*)::int as n from public.time_entries where workspace_id = $1`, [
      f.b.workspaceId,
    ]);
    expect(rows[0].n).toBe(1);
  });

  it("refuses a forged workspace_id for a person who belongs to both workspaces", async () => {
    // The A member also joins B. Writing B's workspace_id with A's project must still fail.
    await db.sql(
      `insert into public.members (workspace_id, user_id, email, name, role) values ($1, $2, 'member@a.example.com', 'A in B', 'member')`,
      [f.b.workspaceId, f.a.users.member],
    );
    await expect(
      asMember((sql) =>
        sql(insertSql, [f.b.workspaceId, member, f.a.openProjectId, f.a.taskIds[0], "2026-11-30", 60, "x"]),
      ),
    ).rejects.toThrow();
  });

  it("refuses moving an entry into a closed month and out of one, with month_locked", async () => {
    const base = { workspaceId: ws, memberId: member, projectId: f.a.assignedProjectId, taskId: f.a.taskIds[0] };
    const open = await insertEntry(db, { ...base, date: "2026-11-10" });
    // The lock trigger refuses the superuser too, so write the October entry with the lock removed.
    await db.sql(`delete from public.month_locks where workspace_id = $1`, [ws]);
    const closed = await insertEntry(db, { ...base, date: "2026-10-10" });
    await db.sql(`insert into public.month_locks (workspace_id, month) values ($1, '2026-10-01')`, [ws]);

    await expect(
      asMember((sql) => sql(`update public.time_entries set entry_date = '2026-10-20' where id = $1`, [open])),
    ).rejects.toThrow(LOCKED);
    await expect(
      asMember((sql) => sql(`update public.time_entries set entry_date = '2026-11-20' where id = $1`, [closed])),
    ).rejects.toThrow(LOCKED);
  });

  it("copy skips target dates in a closed month and reports the count", async () => {
    // Source: two entries on Sep 29 and one on Sep 30; the copy maps Sep 29 -> Sep 30 and
    // Sep 30 -> Oct 1. October is closed, so the Sep 30 source is skipped.
    const base = { workspaceId: ws, memberId: member, projectId: f.a.assignedProjectId, taskId: f.a.taskIds[0] };
    await insertEntry(db, { ...base, date: "2026-09-29", minutes: 30 });
    await insertEntry(db, { ...base, date: "2026-09-29", minutes: 45 });
    await insertEntry(db, { ...base, date: "2026-09-30", minutes: 60 });

    const result = await asMember(async (sql) => {
      const sources = (await sql(
        `select entry_date::text as "entryDate", project_id as "projectId", task_id as "taskId", minutes, note
         from public.time_entries where member_id = $1 and entry_date in ('2026-09-29', '2026-09-30')`,
        [member],
      )) as { entryDate: string; projectId: string; taskId: string; minutes: number; note: string }[];
      const locks = await sql(`select month::text as month from public.month_locks where workspace_id = $1`, [ws]);
      const plan = planCopy(
        sources.map((s) => ({ ...s, start: null, end: null })),
        ["2026-09-29", "2026-09-30"],
        ["2026-09-30", "2026-10-01"],
        locks.map((l) => l.month as string),
      );
      for (const row of plan.rows) {
        await sql(insertSql, [ws, member, row.projectId, row.taskId, row.entryDate, row.minutes, row.note]);
      }
      return plan;
    });

    expect(result.rows).toHaveLength(2);
    expect(result.skipped).toBe(1);
    const rows = await db.sql(
      `select entry_date::text as d, count(*)::int as n from public.time_entries where member_id = $1 group by 1 order by 1`,
      [member],
    );
    expect(rows).toEqual([
      { d: "2026-09-29", n: 2 },
      { d: "2026-09-30", n: 3 },
    ]);
  });

  it("refuses a copy row that lands in a closed month", async () => {
    await expect(
      asMember((sql) => sql(insertSql, [ws, member, f.a.assignedProjectId, f.a.taskIds[0], "2026-10-01", 60, "x"])),
    ).rejects.toThrow(LOCKED);
  });
});
