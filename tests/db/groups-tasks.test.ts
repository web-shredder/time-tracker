// Task groups (migration 0029): first-class groups with a kind, the text column kept in step,
// policies per role, workspace isolation, a new workspace's standard groups, and hidden groups per
// project, which drop out of the picker except for tasks the person used on the project in the
// last 30 days (Recent).
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pickerTasks, type TaskInfo } from "../../src/domain/tasks/picker";
import { STANDARD_TASKS, TASK_GROUPS } from "../../src/domain/tasks/standard";
import { seedTwoWorkspaces, type Fixture, type Role } from "./fixtures";
import { makeDb, type TestDb } from "./harness";

const RLS = /row-level security|permission denied|violates/i;

describe("task groups", () => {
  let db: TestDb;
  let f: Fixture;
  let ws: string;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    ws = f.a.workspaceId;
  });

  afterEach(async () => {
    await db.close();
  });

  const as = <T>(role: Role, fn: (sql: (q: string, p?: unknown[]) => Promise<Record<string, unknown>[]>) => Promise<T>) =>
    db.asUser(f.a.users[role], fn);
  const groupId = async (name: string, workspace = ws) =>
    (await db.sql(`select id from public.task_groups where workspace_id = $1 and name = $2`, [workspace, name]))[0]?.id as string;

  it("each workspace has the eight standard groups with their kinds, in order", async () => {
    const rows = await db.sql(`select name, kind from public.task_groups where workspace_id = $1 order by sort_order`, [ws]);
    expect(rows.map((r) => [r.name, r.kind])).toEqual(
      TASK_GROUPS.map((g) => [g.name, g.kind === "client" ? "client_work" : g.kind]),
    );
  });

  it("writing the text group points the task at the group, and choosing a group writes its name", async () => {
    const [t] = await db.sql(`insert into public.tasks (workspace_id, name, task_group) values ($1, 'Probe', 'Measure') returning group_id, task_group`, [ws]);
    expect(t.group_id).toBe(await groupId("Measure"));
    const [u] = await db.sql(`update public.tasks set group_id = $1 where name = 'Probe' and workspace_id = $2 returning task_group`, [await groupId("Plan"), ws]);
    expect(u.task_group).toBe("Plan");
  });

  it("renaming a group renames it on its tasks", async () => {
    const plan = await groupId("Plan");
    await db.sql(`update public.tasks set group_id = $1 where id = $2`, [plan, f.a.taskIds[0]]);
    await as("admin", (sql) => sql(`update public.task_groups set name = 'Strategy' where id = $1`, [plan]));
    const [t] = await db.sql(`select task_group from public.tasks where id = $1`, [f.a.taskIds[0]]);
    expect(t.task_group).toBe("Strategy");
  });

  it("a group with tasks cannot be deleted", async () => {
    const plan = await groupId("Plan");
    await db.sql(`update public.tasks set group_id = $1 where id = $2`, [plan, f.a.taskIds[0]]);
    await expect(as("owner", (sql) => sql(`delete from public.task_groups where id = $1`, [plan]))).rejects.toThrow();
  });

  it("owners and admins manage groups; managers and members read them", async () => {
    for (const role of ["owner", "admin"] as Role[]) {
      await as(role, (sql) => sql(`insert into public.task_groups (workspace_id, name, kind, sort_order) values ($1, $2, 'client_work', 9)`, [ws, `Extra ${role}`]));
    }
    for (const role of ["manager", "member"] as Role[]) {
      const rows = await as(role, (sql) => sql(`select name from public.task_groups`));
      expect(rows.length).toBe(10);
      await expect(
        as(role, (sql) => sql(`insert into public.task_groups (workspace_id, name, kind) values ($1, 'Nope', 'internal')`, [ws])),
      ).rejects.toThrow(RLS);
      expect(await as(role, (sql) => sql(`update public.task_groups set name = 'Nope' returning id`))).toEqual([]);
    }
    expect(await db.asUser(f.b.userId, (sql) => sql(`select id from public.task_groups where workspace_id = $1`, [ws]))).toEqual([]);
  });

  it("a task cannot point at another workspace's group", async () => {
    await expect(db.sql(`update public.tasks set group_id = $1 where id = $2`, [await groupId("Plan", f.b.workspaceId), f.a.taskIds[0]])).rejects.toThrow();
  });

  it("hides: a manager hides groups on projects they manage; members and other projects are refused", async () => {
    const internal = await groupId("Internal");
    await as("manager", (sql) =>
      sql(`insert into public.project_task_group_hides (project_id, group_id, workspace_id) values ($1, $2, $3)`, [f.a.assignedProjectId, internal, ws]),
    );
    await expect(
      as("manager", (sql) =>
        sql(`insert into public.project_task_group_hides (project_id, group_id, workspace_id) values ($1, $2, $3)`, [f.a.openProjectId, internal, ws]),
      ),
    ).rejects.toThrow(RLS);
    await expect(
      as("member", (sql) =>
        sql(`insert into public.project_task_group_hides (project_id, group_id, workspace_id) values ($1, $2, $3)`, [f.a.openProjectId, internal, ws]),
      ),
    ).rejects.toThrow(RLS);
    const read = await as("member", (sql) => sql(`select group_id from public.project_task_group_hides`));
    expect(read.map((r) => r.group_id)).toEqual([internal]);
    await expect(
      db.sql(`insert into public.project_task_group_hides (project_id, group_id, workspace_id) values ($1, $2, $3)`, [f.b.projectId, internal, ws]),
    ).rejects.toThrow();
  });

  it("a new workspace gets the standard groups and its standard tasks point at them", async () => {
    const user = randomUUID();
    await db.sql(`insert into auth.users (id, email, email_confirmed_at) values ($1, 'new@n.example.com', now())`, [user]);
    const [{ id }] = await db.asUser(user, (sql) => sql(`select public.create_workspace('New', 'new-ws') as id`));
    const tasks = await db.sql(
      `select t.name, g.name as group_name from public.tasks t join public.task_groups g on g.id = t.group_id where t.workspace_id = $1`,
      [id],
    );
    expect(tasks).toHaveLength(STANDARD_TASKS.length);
    expect(tasks.every((t) => STANDARD_TASKS.find((s) => s.name === t.name)?.group === t.group_name)).toBe(true);
  });

  it("the standard list for a project kind reads the group's kind", async () => {
    const internalGroup = await groupId("Internal");
    await db.sql(`update public.task_groups set name = 'Team time' where id = $1`, [internalGroup]);
    await db.sql(`update public.tasks set is_standard = true, group_id = $1 where id = $2`, [internalGroup, f.a.taskIds[1]]);
    const projectId = randomUUID();
    await db.sql(`insert into public.projects (id, workspace_id, client_id, name, type) values ($1, $2, $3, 'Ops', 'internal')`, [projectId, ws, f.a.clientId]);
    const rows = await db.sql(`select task_id from app.standard_target($1, $2)`, [ws, `{${projectId}}`]);
    expect(rows.map((r) => r.task_id)).toEqual([f.a.taskIds[1]]);
  });

  describe("picker with hidden groups", () => {
    const task = (id: string, group: string, groupId: string, sortOrder = 1): TaskInfo & { groupId: string } => ({
      id,
      name: id,
      description: null,
      group,
      groupId,
      sortOrder,
    });
    const tasks = [
      task("plan1", "Plan", "g-plan"),
      task("plan2", "Plan", "g-plan", 2),
      task("meet1", "Run the account", "g-run"),
      task("meet2", "Run the account", "g-run", 2),
      task("meas1", "Measure", "g-measure"),
      task("meas2", "Measure", "g-measure", 2),
    ];

    it("leaves out a hidden group's tasks", () => {
      const r = pickerTasks(tasks, new Set(["g-measure"]), []);
      expect(r.tasks.map((t) => t.id)).toEqual(["plan1", "plan2", "meet1", "meet2"]);
      expect(r.recentTaskIds).toEqual([]);
    });

    it("keeps a hidden task the person used on the project in the last 30 days, under Recent only", () => {
      const usage = [
        { taskId: "meas2", minutes: 120, lastDate: "2026-11-20" },
        { taskId: "plan1", minutes: 60, lastDate: "2026-11-21" },
      ];
      const r = pickerTasks(tasks, new Set(["g-measure"]), usage);
      expect(r.recentTaskIds).toEqual(["meas2", "plan1"]);
      expect(r.tasks.map((t) => [t.id, t.recentOnly ?? false])).toEqual([
        ["plan1", false],
        ["plan2", false],
        ["meas2", true],
        ["meet1", false],
        ["meet2", false],
      ]);
    });

    it("reads the hides and usage from the database the way the picker loader does", async () => {
      const plan = await groupId("Plan");
      const internal = await groupId("Internal");
      await db.sql(`update public.tasks set group_id = $1 where id = $2`, [plan, f.a.taskIds[0]]);
      await db.sql(`update public.tasks set group_id = $1 where id = $2`, [internal, f.a.taskIds[1]]);
      await db.sql(`insert into public.project_task_group_hides (project_id, group_id, workspace_id) values ($1, $2, $3)`, [f.a.openProjectId, internal, ws]);
      const rows = await db.asUser(f.a.users.member, (sql) =>
        sql(
          `select t.id, t.name, t.description, t.task_group, t.group_id, t.sort_order,
             exists (select 1 from public.project_task_group_hides h where h.project_id = pt.project_id and h.group_id = t.group_id) as hidden
           from public.project_tasks pt join public.tasks t on t.id = pt.task_id where pt.project_id = $1`,
          [f.a.openProjectId],
        ),
      );
      const hidden = new Set(rows.filter((r) => r.hidden).map((r) => r.group_id as string));
      const r = pickerTasks(
        rows.map((x) => ({ id: x.id as string, name: x.name as string, description: null, group: x.task_group as string, groupId: x.group_id as string, sortOrder: null })),
        hidden,
        [],
      );
      expect(r.tasks.map((t) => t.id)).toEqual([f.a.taskIds[0]]);
    });
  });
});
