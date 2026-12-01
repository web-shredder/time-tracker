import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Plan } from "../../src/domain/tasks/plan";
import { STANDARD_TASKS, standardSortOrder, TASK_GROUPS } from "../../src/domain/tasks/standard";
import { readAggregates, revertStandardization, standardizeTasks } from "../../src/server/task-standardize";
import { insertEntry, seedTwoWorkspaces, type Fixture } from "./fixtures";
import { makeDb, type Row, type TestDb } from "./harness";

const PLAN: Plan = {
  tasks: {
    Strategy: { client: "account-strategy", confidence: "mixed", rules: { client: ["meeting"] } },
    Admin: {
      client: "project-management",
      internal: "admin-and-operations",
      time_off: "vacation",
      confidence: "mixed",
      rules: { time_off: ["holiday", "sick", "otherLeave"] },
    },
  },
  fallback: { client: "project-management", internal: "admin-and-operations", time_off: "vacation" },
};

describe("standard task list", () => {
  let db: TestDb;
  let f: Fixture;
  let ws: string;
  let internalProject: string;
  let timeOffProject: string;
  const entries: Record<string, string> = {};
  const conn = () => ({ query: (q: string, p?: unknown[]) => db.sql(q, p ?? []) });

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    ws = f.a.workspaceId;
    internalProject = randomUUID();
    timeOffProject = randomUUID();
    const [strategy, admin] = f.a.taskIds;
    const member = f.a.members.member;
    await db.sql(`
      insert into public.projects (id, workspace_id, client_id, name, type, open_to_all) values
        ('${internalProject}', '${ws}', '${f.a.clientId}', 'Operations', 'internal', true),
        ('${timeOffProject}', '${ws}', '${f.a.clientId}', 'Time off', 'time_off', true);
      insert into public.project_tasks (project_id, task_id, workspace_id, billable) values
        ('${internalProject}', '${admin}', '${ws}', false),
        ('${timeOffProject}', '${admin}', '${ws}', false);
      insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from) values
        ('${ws}', '${member}', 'billable', 12000, '2025-01-01'),
        ('${ws}', '${member}', 'cost', 6000, '2025-01-01');
    `);
    const base = { workspaceId: ws, memberId: member };
    const notes: [string, string, string, string, string][] = [
      ["meeting", f.a.openProjectId, strategy, "2026-02-03", "Weekly meeting with the client"],
      ["roadmap", f.a.openProjectId, strategy, "2026-02-04", "Drafted the roadmap"],
      ["locked", f.a.assignedProjectId, strategy, "2026-01-12", "Kickoff call"],
      ["clientAdmin", f.a.assignedProjectId, admin, "2026-02-05", "Asana cleanup"],
      ["internal", internalProject, admin, "2026-02-06", "Daily admin"],
      ["holiday", timeOffProject, admin, "2026-02-16", "PTO - Presidents Day holiday"],
      ["vacation", timeOffProject, admin, "2026-02-17", "PTO"],
    ];
    for (const [key, projectId, taskId, date, note] of notes) {
      entries[key] = await insertEntry(db, { ...base, projectId, taskId, date });
      await db.sql("update public.time_entries set note = $2 where id = $1", [entries[key], note]);
    }
    // Stored rates that the rate rules would not produce, as the Harvest import leaves them.
    await db.sql(`update public.time_entry_money set billable_rate_cents = 777 where workspace_id = '${ws}'`);
    await db.sql(`update public.time_entry_costs set cost_rate_cents = 333 where workspace_id = '${ws}'`);
    await db.sql(
      `insert into public.month_locks (workspace_id, month, locked_by) values ('${ws}', '2026-01-01', '${f.a.members.owner}')`,
    );
  });

  afterEach(async () => {
    await db.close();
  });

  const taskOf = async (entryId: string) =>
    (
      await db.sql(
        `select t.name, e.original_task_id, e.updated_at::text as updated_at from public.time_entries e
         join public.tasks t on t.id = e.task_id where e.id = $1`,
        [entryId],
      )
    )[0];

  const state = async () => ({
    entries: await db.sql(
      `select id, task_id, original_task_id, billable, updated_at::text as updated_at from public.time_entries
       where workspace_id = $1 order by id`,
      [ws],
    ),
    links: await db.sql(
      "select project_id, task_id, billable from public.project_tasks where workspace_id = $1 order by 1, 2",
      [ws],
    ),
    tasks: await db.sql(
      "select id, name, archived_at, merged_into, is_standard from public.tasks where workspace_id = $1 order by id",
      [ws],
    ),
    money: await db.sql("select * from public.time_entry_money where workspace_id = $1 order by entry_id", [ws]),
    costs: await db.sql("select * from public.time_entry_costs where workspace_id = $1 order by entry_id", [ws]),
  });

  it("moves entries to the standard tasks and changes nothing else", async () => {
    const before = await state();
    const aggBefore = await readAggregates(conn(), ws);
    const r = await standardizeTasks(conn(), { workspaceId: ws, plan: PLAN, dryRun: false });

    expect(r.standardCreated).toBe(STANDARD_TASKS.length);
    expect(r.entriesRemapped).toBe(7);
    expect((await taskOf(entries.meeting)).name).toBe("Client meetings");
    expect((await taskOf(entries.roadmap)).name).toBe("Account strategy");
    expect((await taskOf(entries.locked)).name).toBe("Client meetings");
    expect((await taskOf(entries.clientAdmin)).name).toBe("Project management");
    expect((await taskOf(entries.internal)).name).toBe("Admin and operations");
    expect((await taskOf(entries.holiday)).name).toBe("Holiday");
    expect((await taskOf(entries.vacation)).name).toBe("Vacation");
    expect((await taskOf(entries.meeting)).original_task_id).toBe(f.a.taskIds[0]);

    const after = await state();
    // Billable, stored rates and updated_at are exactly as before.
    expect(after.entries.map((e) => [e.id, e.billable, e.updated_at])).toEqual(
      before.entries.map((e) => [e.id, e.billable, e.updated_at]),
    );
    expect(after.money).toEqual(before.money);
    expect(after.costs).toEqual(before.costs);
    expect(r.after).toEqual(aggBefore);

    // Each active project has exactly the standard list of its kind.
    const lists = await db.sql(
      `select p.name as project, array_agg(t.name order by t.task_group, t.sort_order) as tasks, bool_and(pt.billable = t.billable_default) as defaults
       from public.project_tasks pt join public.projects p on p.id = pt.project_id join public.tasks t on t.id = pt.task_id
       where pt.workspace_id = $1 group by p.name`,
      [ws],
    );
    const byProject = Object.fromEntries(lists.map((l) => [l.project, l]));
    expect((byProject["A open"].tasks as string[]).length).toBe(13);
    expect(byProject.Operations.tasks).toHaveLength(7);
    expect(byProject["Time off"].tasks).toHaveLength(4);
    expect(lists.every((l) => l.defaults)).toBe(true);

    // Old tasks are archived and point at the task that took most of their time.
    const old = await db.sql(
      `select t.name, t.archived_at is not null as archived, m.name as merged from public.tasks t
       left join public.tasks m on m.id = t.merged_into where t.workspace_id = $1 and not t.is_standard order by t.name`,
      [ws],
    );
    expect(old).toEqual([
      { name: "Admin", archived: true, merged: "Vacation" },
      { name: "Strategy", archived: true, merged: "Client meetings" },
    ]);
    const audit = await db.sql(
      "select detail from public.audit_log where workspace_id = $1 and action = 'tasks_standardized'",
      [ws],
    );
    expect(audit).toHaveLength(1);
    expect((audit[0].detail as Row).entries_remapped).toBe(7);

    // Workspace B is untouched.
    expect(await db.sql("select count(*)::int as n from public.tasks where workspace_id = $1", [f.b.workspaceId])).toEqual([{ n: 1 }]);
  });

  it("changes nothing on a dry run", async () => {
    const before = await state();
    await standardizeTasks(conn(), { workspaceId: ws, plan: PLAN, dryRun: true });
    expect(await state()).toEqual(before);
  });

  it("refuses a plan that leaves out a task with entries", async () => {
    const plan: Plan = { ...PLAN, tasks: { Strategy: PLAN.tasks.Strategy } };
    await expect(standardizeTasks(conn(), { workspaceId: ws, plan, dryRun: false })).rejects.toThrow(/Admin/);
    expect(await db.sql("select count(*)::int as n from app.task_standardization_runs")).toEqual([{ n: 0 }]);
  });

  it("revert restores entries, links and tasks exactly", async () => {
    const before = await state();
    await standardizeTasks(conn(), { workspaceId: ws, plan: PLAN, dryRun: false });
    const r = await revertStandardization(conn(), { workspaceId: ws, dryRun: false });
    expect(r.entriesRestored).toBe(7);
    expect(r.standardDeleted).toBe(STANDARD_TASKS.length);
    expect(await state()).toEqual(before);
    await expect(revertStandardization(conn(), { workspaceId: ws, dryRun: false })).rejects.toThrow(/no standardization/);
  });

  it("runs again for tasks added since, and revert undoes both runs", async () => {
    const before = await state();
    await standardizeTasks(conn(), { workspaceId: ws, plan: PLAN, dryRun: false });
    // An old-style task comes back, as a re-seeded sample workspace does.
    const [extra] = await db.sql(
      `insert into public.tasks (workspace_id, name) values ('${ws}', 'Strategy') returning id`,
    );
    await db.sql(
      `insert into public.project_tasks (project_id, task_id, workspace_id) values ('${f.a.openProjectId}', '${extra.id}', '${ws}')`,
    );
    const extraEntry = await insertEntry(db, {
      workspaceId: ws,
      memberId: f.a.members.member,
      projectId: f.a.openProjectId,
      taskId: extra.id as string,
      date: "2026-02-10",
    });
    const middle = await state();
    const r = await standardizeTasks(conn(), { workspaceId: ws, plan: PLAN, dryRun: false });
    expect(r.standardCreated).toBe(0);
    expect(r.entriesRemapped).toBe(1);
    expect((await taskOf(extraEntry)).name).toBe("Account strategy");

    await revertStandardization(conn(), { workspaceId: ws, dryRun: false });
    const after = await state();
    // Everything from before the first run is back; the new task and entry are as they were added.
    expect(after.entries).toEqual(middle.entries.map((e) => (e.id === extraEntry ? e : before.entries.find((b) => b.id === e.id))));
    expect(after.tasks.filter((t) => t.id !== extra.id)).toEqual(before.tasks);
    expect(after.links.filter((l) => l.task_id !== extra.id)).toEqual(before.links);
  });

  it("a task change in a closed month is refused outside the maintenance path", async () => {
    await expect(
      db.sql("update public.time_entries set task_id = $2 where id = $1", [entries.locked, f.a.taskIds[1]]),
    ).rejects.toThrow(/month_locked/);
    // The maintenance setting allows the task only; another field still fails.
    await expect(
      db.sql(`begin; select set_config('app.task_remap', 'on', true);
              update public.time_entries set minutes = 30 where id = '${entries.locked}'; commit;`),
    ).rejects.toThrow(/month_locked/);
    await db.sql("rollback");
  });

  it("a member cannot edit tasks or set an entry's original task", async () => {
    const asMember = (q: string, p: unknown[] = []) => db.asUser(f.a.users.member, (sql) => sql(q, p));
    expect(
      await asMember("update public.tasks set description = 'x' where workspace_id = $1 returning id", [ws]),
    ).toEqual([]);
    await expect(
      asMember("insert into public.tasks (workspace_id, name) values ($1, 'Mine')", [ws]),
    ).rejects.toThrow(/row-level security/);
    await expect(
      asMember("update public.time_entries set original_task_id = task_id where id = $1", [entries.clientAdmin]),
    ).rejects.toThrow(/original_task_locked/);
    // An owner cannot either; only the standardization writes it.
    await expect(
      db.asUser(f.a.users.owner, (sql) =>
        sql("update public.time_entries set original_task_id = task_id where id = $1", [entries.clientAdmin]),
      ),
    ).rejects.toThrow(/original_task_locked/);
    // A manager edits the new task fields.
    const rows = await db.asUser(f.a.users.manager, (sql) =>
      sql("update public.tasks set description = 'Plans.', sort_order = 2 where id = $1 returning id", [f.a.taskIds[0]]),
    );
    expect(rows).toHaveLength(1);
  });

  it("apply_standard_tasks follows each caller's project rights", async () => {
    await standardizeTasks(conn(), { workspaceId: ws, plan: PLAN, dryRun: false });
    // A project with a custom list.
    await db.sql(`delete from public.project_tasks where project_id = '${f.a.assignedProjectId}'`);
    await expect(
      db.asUser(f.a.users.member, (sql) => sql("select public.apply_standard_tasks($1, $2)", [ws, [f.a.assignedProjectId]])),
    ).rejects.toThrow(/not_allowed/);
    const [r] = await db.asUser(f.a.users.manager, (sql) =>
      sql("select public.apply_standard_tasks($1, $2) as n", [ws, [f.a.assignedProjectId]]),
    );
    expect(r.n).toBe(1);
    // The open project is not one the manager manages.
    await expect(
      db.asUser(f.a.users.manager, (sql) => sql("select public.apply_standard_tasks($1, $2)", [ws, [f.a.openProjectId]])),
    ).rejects.toThrow(/not_allowed/);
    const [all] = await db.asUser(f.a.users.admin, (sql) => sql("select public.apply_standard_tasks($1) as n", [ws]));
    expect(all.n).toBe(0);
  });

  it("create_workspace inserts the standard list from src/domain/tasks/standard.ts", async () => {
    const userId = randomUUID();
    await db.sql(`insert into auth.users (id, email) values ('${userId}', 'new@example.com')`);
    const [row] = await db.asUser(userId, (sql) => sql("select public.create_workspace('New', 'new-ws') as id"));
    const tasks = await db.sql(
      `select name, description, task_group, sort_order, billable_default, is_standard from public.tasks
       where workspace_id = $1 order by name`,
      [row.id],
    );
    expect(tasks).toEqual(
      [...STANDARD_TASKS]
        .sort((a, b) => (a.name < b.name ? -1 : 1))
        .map((t) => ({
          name: t.name,
          description: t.description,
          task_group: t.group,
          sort_order: standardSortOrder(t),
          billable_default: t.billable,
          is_standard: true,
        })),
    );
  });

  it("app.task_kind matches the groups in src/domain/tasks/standard.ts", async () => {
    for (const g of TASK_GROUPS) {
      const [r] = await db.sql("select app.task_kind($1) as k", [g.name]);
      expect(r.k).toBe(g.kind);
    }
  });
});
