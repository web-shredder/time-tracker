// The guided Harvest import (migration 0041): importer options, one import at a time, task
// mapping with undo, the standard list templates, and cost rates after an import.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { STANDARD_TASKS } from "../../src/domain/tasks/standard";
import { templateByKey, templateSortOrder } from "../../src/domain/tasks/templates";
import { runImport, type ImportSelection } from "../../src/server/harvest/import";
import { createRun } from "../../src/server/harvest/run-tracker";
import { harvestFixture } from "../fixtures/harvest";
import { seedTwoWorkspaces, type Fixture } from "./fixtures";
import { makeDb, type Row, type TestDb } from "./harness";

const REFUSED = /Only an owner|permission denied/;

async function addStandardTasks(db: TestDb, ws: string) {
  for (const [i, t] of STANDARD_TASKS.entries()) {
    await db.sql(
      `insert into public.tasks (workspace_id, name, description, task_group, sort_order, billable_default, is_standard)
       values ($1, $2, $3, $4, $5, $6, true)`,
      [ws, t.name, t.description, t.group, i + 1, t.billable],
    );
  }
}

async function importInto(db: TestDb, ws: string, actor: string, select: ImportSelection = {}) {
  const f = harvestFixture();
  return runImport({ query: db.sql }, ws, f, { dryRun: false, actorMemberId: actor, select });
}

/** Every entry's task, original task, minutes, billable flag and stored rates, by Harvest id. */
async function entryState(db: TestDb, ws: string): Promise<Row[]> {
  return db.sql(
    `select e.harvest_id::int as h, e.task_id, e.original_task_id, e.minutes, e.billable, e.updated_at::text as u,
       m.billable_rate_cents as b, c.cost_rate_cents as c
     from public.time_entries e
     left join public.time_entry_money m on m.entry_id = e.id
     left join public.time_entry_costs c on c.entry_id = e.id
     where e.workspace_id = $1 order by e.id`,
    [ws],
  );
}

async function listState(db: TestDb, ws: string) {
  return {
    links: await db.sql(
      "select project_id, task_id, billable from public.project_tasks where workspace_id = $1 order by project_id, task_id",
      [ws],
    ),
    tasks: await db.sql(
      `select id, name, archived_at is not null as archived, merged_into, is_standard, group_id, sort_order
       from public.tasks where workspace_id = $1 order by id`,
      [ws],
    ),
  };
}

/** A standard task's id, or (standard false) an imported Harvest task's id. */
const taskId = async (db: TestDb, ws: string, name: string, standard: boolean) =>
  (
    await db.sql(
      `select id from public.tasks where workspace_id = $1 and name = $2 and is_standard = $3
         and (is_standard or harvest_id is not null)`,
      [ws, name, standard],
    )
  )[0].id as string;

const groupId = async (db: TestDb, ws: string, name: string) =>
  (await db.sql("select id from public.task_groups where workspace_id = $1 and name = $2", [ws, name]))[0].id as string;

describe("guided import", () => {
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

  describe("importer options", () => {
    it("imports only active clients and projects, and only entries from the earliest date", async () => {
      const r = await importInto(db, ws, f.a.members.owner, { activeOnly: true, from: "2026-02-05" });
      // Project 404 is archived in the fixture: its entries 508 and 509 are left out.
      expect(r.excluded).toEqual({ clients: 0, projects: 1, entriesArchived: 2, entriesBeforeFrom: 4 });
      const projects = await db.sql("select harvest_id::int as h from public.projects where workspace_id = $1 and harvest_id is not null order by 1", [ws]);
      expect(projects.map((p) => p.h)).toEqual([401, 402, 403]);
      const entries = await db.sql(
        "select harvest_id::int as h from public.time_entries where workspace_id = $1 and harvest_id is not null order by 1",
        [ws],
      );
      expect(entries.map((e) => e.h)).toEqual([505, 506, 507, 510, 511, 512]);
    });

    it("adds new people as archived placeholders that cannot be claimed by signing in", async () => {
      await importInto(db, ws, f.a.members.owner, { people: "placeholder" });
      const people = await db.sql(
        "select email::text, archived_at is not null as archived from public.members where workspace_id = $1 and harvest_id is not null order by harvest_id",
        [ws],
      );
      expect(people.every((p) => p.archived === true)).toBe(true);
      // An import with invitations later makes the active ones invited members.
      await importInto(db, ws, f.a.members.owner, { people: "invite" });
      const after = await db.sql(
        "select harvest_id::int as h, archived_at is not null as archived from public.members where workspace_id = $1 and harvest_id is not null order by harvest_id",
        [ws],
      );
      expect(after).toEqual([
        { h: 301, archived: false },
        { h: 302, archived: false },
        { h: 303, archived: true },
      ]);
    });

    it("refuses a workspace scheduled for deletion and writes nothing", async () => {
      await db.sql(`select set_config('app.deletion_op', 'on', false);
        update public.workspaces set deletion_requested_at = now(), deletion_due_at = now() + interval '7 days' where id = '${ws}';
        select set_config('app.deletion_op', '', false);`);
      await expect(importInto(db, ws, f.a.members.owner)).rejects.toThrow(/scheduled for deletion/);
      expect(await db.sql("select 1 from public.clients where workspace_id = $1 and harvest_id is not null", [ws])).toEqual([]);
    });

    it("keeps imported cost rates from an admin of the workspace", async () => {
      await importInto(db, ws, f.a.members.owner);
      const owner = await db.asUser(f.a.users.owner, (sql) => sql("select count(*)::int as n from public.time_entry_costs where workspace_id = $1", [ws]));
      expect(owner[0].n).toBe(12);
      for (const role of ["admin", "manager", "member"] as const) {
        const costs = await db.asUser(f.a.users[role], (sql) => sql("select count(*)::int as n from public.time_entry_costs where workspace_id = $1", [ws]));
        expect(costs[0].n, role).toBe(0);
        const rates = await db.asUser(f.a.users[role], (sql) =>
          sql("select count(*)::int as n from public.member_rates where workspace_id = $1 and kind = 'cost'", [ws]),
        );
        expect(rates[0].n, role).toBe(0);
      }
    });
  });

  describe("one import at a time", () => {
    const q = () => ({ query: (sql: string, params: unknown[]) => db.sql(sql, params) });

    it("allows one running import per workspace and frees a stopped one", async () => {
      const scope = { workspaceId: ws, memberId: f.a.members.owner };
      const first = randomUUID();
      await createRun(q(), scope, first, { people: "invite" });
      await expect(createRun(q(), scope, randomUUID(), {})).rejects.toThrow(/already running/);
      // Another workspace is not blocked.
      await createRun(q(), { workspaceId: f.b.workspaceId, memberId: f.b.memberId }, randomUUID(), {});
      // A run whose row stopped changing 10 minutes ago no longer blocks, and is marked failed.
      await db.sql("update public.import_runs set updated_at = now() - interval '11 minutes' where id = $1", [first]);
      await createRun(q(), scope, randomUUID(), {});
      const [row] = await db.sql("select status, error from public.import_runs where id = $1", [first]);
      expect(row.status).toBe("failed");
      expect(String(row.error)).toMatch(/stopped before it finished/);
    });

    it("refuses a second running row at the database even without the function", async () => {
      await db.sql("insert into public.import_runs (id, workspace_id, dry_run) values ($1, $2, false)", [randomUUID(), ws]);
      await expect(
        db.sql("insert into public.import_runs (id, workspace_id, dry_run) values ($1, $2, false)", [randomUUID(), ws]),
      ).rejects.toThrow(/duplicate key|unique/);
    });

    it("is not callable by people", async () => {
      await expect(
        db.asUser(f.a.users.owner, (sql) => sql("select app.claim_import_run($1, $2, $3, '{}')", [randomUUID(), ws, f.a.members.owner])),
      ).rejects.toThrow(/permission denied/);
    });
  });

  describe("task mapping", () => {
    beforeEach(async () => {
      await addStandardTasks(db, ws);
      await importInto(db, ws, f.a.members.owner);
      // A closed month: the mapping may still change the task of its entries, and nothing else.
      await db.sql("insert into public.month_locks (workspace_id, month) values ($1, '2026-02-01')", [ws]);
    });

    const mapping = async () => [
      { task_id: await taskId(db, ws, "Strategy", false), kind: "client", target_id: await taskId(db, ws, "Account strategy", true) },
      { task_id: await taskId(db, ws, "Writing", false), kind: "client", target_id: await taskId(db, ws, "Content writing", true) },
      { task_id: await taskId(db, ws, "Admin", false), kind: "client", target_id: await taskId(db, ws, "Project management", true) },
      { task_id: await taskId(db, ws, "Admin", false), kind: "internal", keep_group_id: await groupId(db, ws, "Internal") },
    ];
    // The mapping is read before the transaction opens: PGlite has one connection.
    const apply = async (role: "owner" | "admin" = "owner", m?: unknown) => {
      const payload = JSON.stringify(m ?? (await mapping()));
      return db.asUser(f.a.users[role], async (sql) => (await sql("select public.apply_task_mapping($1, $2::jsonb) as r", [ws, payload]))[0].r);
    };

    it("lists imported tasks with entries and hours per kind of project", async () => {
      const rows = await db.asUser(f.a.users.owner, (sql) => sql("select name, kind, entries::int, minutes::int from public.imported_task_usage($1) order by name, kind", [ws]));
      expect(rows).toEqual([
        { name: "Admin", kind: "client", entries: 1, minutes: 60 },
        { name: "Admin", kind: "internal", entries: 3, minutes: 615 },
        { name: "Strategy", kind: "client", entries: 3, minutes: 360 },
        { name: "Writing", kind: "client", entries: 5, minutes: 561 },
      ]);
    });

    it("is owner only", async () => {
      await expect(apply("admin")).rejects.toThrow(REFUSED);
      await expect(db.asUser(f.a.users.admin, (sql) => sql("select * from public.imported_task_usage($1)", [ws]))).rejects.toThrow(REFUSED);
      await expect(db.asUser(f.a.users.admin, (sql) => sql("select public.undo_task_mapping($1)", [ws]))).rejects.toThrow(REFUSED);
      await expect(db.asUser(f.b.userId, (sql) => sql("select public.task_mapping_status($1)", [ws]))).rejects.toThrow(REFUSED);
    });

    it("moves entries without changing hours, billable flags or stored rates, and undo restores exactly", async () => {
      const before = await entryState(db, ws);
      const listsBefore = await listState(db, ws);
      const otherBefore = { entries: await entryState(db, f.b.workspaceId), lists: await listState(db, f.b.workspaceId) };

      const r = await apply();
      expect(r).toMatchObject({ entries_moved: 9, tasks_merged: 2, tasks_kept: 1 });

      const after = await entryState(db, ws);
      const strip = (rows: Row[]) =>
        rows.map((r) => {
          const rest = { ...r };
          delete rest.task_id;
          delete rest.original_task_id;
          return rest;
        });
      expect(strip(after)).toEqual(strip(before));
      const writing = await taskId(db, ws, "Content writing", true);
      const oldWriting = await taskId(db, ws, "Writing", false);
      expect(after.filter((e) => e.original_task_id === oldWriting).every((e) => e.task_id === writing)).toBe(true);
      // Admin stays as its own task for internal entries, in the Internal group, on the list.
      const [admin] = await db.sql(
        "select is_standard, task_group, archived_at from public.tasks where workspace_id = $1 and name = 'Admin' and harvest_id is not null",
        [ws],
      );
      expect(admin).toEqual({ is_standard: true, task_group: "Internal", archived_at: null });
      const [strategy] = await db.sql(
        "select t.archived_at is not null as archived, m.name as merged from public.tasks t join public.tasks m on m.id = t.merged_into where t.workspace_id = $1 and t.name = 'Strategy' and t.harvest_id is not null",
        [ws],
      );
      expect(strategy).toEqual({ archived: true, merged: "Account strategy" });
      const status = await db.asUser(f.a.users.owner, (sql) => sql("select public.task_mapping_status($1) as s", [ws]));
      expect(status[0].s).toMatchObject({ detail: { entries_moved: 9 } });
      expect(await db.sql("select action from public.audit_log where workspace_id = $1 and action = 'task_mapping_applied'", [ws])).toHaveLength(1);

      await db.asUser(f.a.users.owner, (sql) => sql("select public.undo_task_mapping($1)", [ws]));
      expect(await entryState(db, ws)).toEqual(before);
      expect(await listState(db, ws)).toEqual(listsBefore);
      expect(await db.asUser(f.a.users.owner, (sql) => sql("select public.task_mapping_status($1) as s", [ws]))).toEqual([{ s: null }]);

      expect({ entries: await entryState(db, f.b.workspaceId), lists: await listState(db, f.b.workspaceId) }).toEqual(otherBefore);
    });

    it("refuses an incomplete mapping, a target of the wrong kind, and nothing changes", async () => {
      const before = await entryState(db, ws);
      const m = await mapping();
      await expect(apply("owner", m.slice(0, 3))).rejects.toThrow(/each kind of project/);
      const wrong = m.map((x) => (x.kind === "internal" ? { task_id: x.task_id, kind: "internal", target_id: m[0].target_id } : x));
      await expect(apply("owner", wrong)).rejects.toThrow(/not on the list for that kind/);
      expect(await entryState(db, ws)).toEqual(before);
    });

    it("cannot be undone after it is dismissed", async () => {
      await apply();
      await db.asUser(f.a.users.owner, (sql) => sql("select public.dismiss_task_mapping($1)", [ws]));
      await expect(db.asUser(f.a.users.owner, (sql) => sql("select public.undo_task_mapping($1)", [ws]))).rejects.toThrow(/no task mapping to undo/);
    });
  });

  describe("standard list templates", () => {
    const paid = templateByKey("paid-media")!;
    const payload = JSON.stringify(
      paid.tasks.map((t) => ({ name: t.name, description: t.description, group: t.group, sort_order: templateSortOrder(paid, t), billable: t.billable })),
    );
    const use = (role: "owner" | "admin", workspace = ws) =>
      db.asUser(f.a.users[role], (sql) => sql("select public.use_task_template($1, $2::jsonb) as r", [workspace, payload]));
    const clientList = async (workspace: string) =>
      (
        await db.sql(
          `select t.name from public.tasks t join public.task_groups g on g.id = t.group_id
           where t.workspace_id = $1 and t.is_standard and t.archived_at is null and g.kind = 'client_work' order by t.name`,
          [workspace],
        )
      ).map((r) => r.name);

    beforeEach(async () => {
      await addStandardTasks(db, ws);
      await addStandardTasks(db, f.b.workspaceId);
    });

    it("swaps the client work list for the owner and leaves internal, time off and other workspaces alone", async () => {
      const internalBefore = await db.sql("select id, name from public.tasks where workspace_id = $1 and task_group in ('Internal', 'Time off') order by id", [ws]);
      const otherBefore = await clientList(f.b.workspaceId);
      await expect(use("admin")).rejects.toThrow(REFUSED);
      await use("owner");
      expect(await clientList(ws)).toEqual(paid.tasks.map((t) => t.name).sort());
      expect(await db.sql("select id, name from public.tasks where workspace_id = $1 and task_group in ('Internal', 'Time off') order by id", [ws])).toEqual(internalBefore);
      expect(await clientList(f.b.workspaceId)).toEqual(otherBefore);
      // Client projects list the new tasks.
      const links = await db.sql(
        "select count(*)::int as n from public.project_tasks pt join public.tasks t on t.id = pt.task_id where pt.project_id = $1 and t.name = 'Campaign management'",
        [f.a.openProjectId],
      );
      expect(links[0].n).toBe(1);
    });

    it("refuses once time is logged to the current list", async () => {
      const task = await taskId(db, ws, "Content writing", true);
      await db.sql(
        "insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes) values ($1, $2, $3, $4, '2026-03-02', 30)",
        [ws, f.a.members.owner, f.a.openProjectId, task],
      );
      const before = await clientList(ws);
      await expect(use("owner")).rejects.toThrow(/already logged to the current standard list/);
      expect(await clientList(ws)).toEqual(before);
    });

    it("works on a freshly imported workspace, before its tasks are mapped", async () => {
      await importInto(db, ws, f.a.members.owner);
      await use("owner");
      expect(await clientList(ws)).toContain("Media planning");
    });
  });
});
