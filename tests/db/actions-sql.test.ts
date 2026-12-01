// The SQL each management action sends, run as a member and as a manager. The actions use the
// signed-in person's client, so these rules are what the screens rely on.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeDb, type Row, type TestDb } from "./harness";
import { seedTwoWorkspaces, type Fixture } from "./fixtures";

const REFUSED = /row-level security|permission denied|Only an owner or admin/;

describe("management actions in SQL", () => {
  let db: TestDb;
  let f: Fixture;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
  });

  afterEach(async () => {
    await db.close();
  });

  const as = (role: keyof Fixture["a"]["users"], query: string, params: unknown[] = []): Promise<Row[]> =>
    db.asUser(f.a.users[role], (sql) => sql(query, params));

  describe("a member is refused on each write", () => {
    const inserts: [string, string, (f: Fixture) => unknown[]][] = [
      ["createClient", "insert into public.clients (workspace_id, name) values ($1, 'New client')", (f) => [f.a.workspaceId]],
      [
        "createProject",
        "insert into public.projects (workspace_id, client_id, name, type) values ($1, $2, 'New project', 'hourly')",
        (f) => [f.a.workspaceId, f.a.clientId],
      ],
      ["createTask", "insert into public.tasks (workspace_id, name) values ($1, 'New task')", (f) => [f.a.workspaceId]],
      [
        "setProjectTasks",
        "insert into public.project_tasks (project_id, task_id, workspace_id, billable) values ($1, $2, $3, true)",
        (f) => [f.a.assignedProjectId, f.a.taskIds[0], f.a.workspaceId],
      ],
      [
        "setProjectMembers",
        "insert into public.project_members (project_id, member_id, workspace_id) values ($1, $2, $3)",
        (f) => [f.a.openProjectId, f.a.members.member, f.a.workspaceId],
      ],
      [
        "setProjectMembers (rate)",
        "insert into public.project_member_rates (project_id, member_id, workspace_id, rate_cents) values ($1, $2, $3, 100)",
        (f) => [f.a.assignedProjectId, f.a.members.member, f.a.workspaceId],
      ],
      [
        "setProjectRate",
        "insert into public.project_rates (project_id, workspace_id, rate_cents) values ($1, $2, 100)",
        (f) => [f.a.openProjectId, f.a.workspaceId],
      ],
      [
        "addRetainerTerms",
        "insert into public.retainer_terms (workspace_id, project_id, effective_from, monthly_minutes) values ($1, $2, '2026-01-01', 600)",
        (f) => [f.a.workspaceId, f.a.assignedProjectId],
      ],
      [
        "inviteMember",
        "insert into public.members (workspace_id, email, name, role) values ($1, 'new@example.com', 'New', 'member')",
        (f) => [f.a.workspaceId],
      ],
      [
        "addMemberRate (billable)",
        "insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from) values ($1, $2, 'billable', 100, '2026-01-01')",
        (f) => [f.a.workspaceId, f.a.members.member],
      ],
      [
        "addMemberRate (cost)",
        "insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from) values ($1, $2, 'cost', 100, '2026-01-01')",
        (f) => [f.a.workspaceId, f.a.members.member],
      ],
      ["closeMonth", "insert into public.month_locks (workspace_id, month) values ($1, '2026-01-01')", (f) => [f.a.workspaceId]],
      ["addWorkspaceDomain", "select public.add_workspace_domain($1)", (f) => [f.a.workspaceId]],
    ];

    for (const [name, query, params] of inserts) {
      it(`${name} is refused`, async () => {
        await expect(as("member", query, params(f))).rejects.toThrow(REFUSED);
      });
    }

    const updates: [string, string, (f: Fixture) => unknown[]][] = [
      ["updateClient", "update public.clients set name = 'x' where id = $1 returning id", (f) => [f.a.clientId]],
      ["archiveClient", "update public.clients set archived_at = now() where id = $1 returning id", (f) => [f.a.clientId]],
      ["updateProject", "update public.projects set name = 'x' where id = $1 returning id", (f) => [f.a.openProjectId]],
      [
        "archiveProject",
        "update public.projects set archived_at = now() where id = $1 returning id",
        (f) => [f.a.assignedProjectId],
      ],
      ["updateTask", "update public.tasks set name = 'x' where id = $1 returning id", (f) => [f.a.taskIds[0]]],
      ["archiveTask", "update public.tasks set archived_at = now() where id = $1 returning id", (f) => [f.a.taskIds[0]]],
      [
        "setProjectTasks (remove)",
        "delete from public.project_tasks where project_id = $1 returning task_id",
        (f) => [f.a.assignedProjectId],
      ],
      [
        "setProjectMembers (remove)",
        "delete from public.project_members where project_id = $1 returning member_id",
        (f) => [f.a.assignedProjectId],
      ],
      ["updateMember", "update public.members set name = 'x' where id = $1 returning id", (f) => [f.a.members.member]],
      [
        "archiveMember",
        "update public.members set archived_at = now() where id = $1 returning id",
        (f) => [f.a.members.manager],
      ],
      ["updateWorkspace", "update public.workspaces set name = 'x' where id = $1 returning id", (f) => [f.a.workspaceId]],
    ];

    for (const [name, query, params] of updates) {
      it(`${name} changes no rows`, async () => {
        expect(await as("member", query, params(f))).toEqual([]);
      });
    }
  });

  describe("a manager", () => {
    it("creates a project and becomes its manager", async () => {
      const rows = await as(
        "manager",
        "insert into public.projects (workspace_id, client_id, name, type) values ($1, $2, 'Managed', 'retainer') returning id",
        [f.a.workspaceId, f.a.clientId],
      );
      expect(rows).toHaveLength(1);
      const projectId = rows[0].id as string;

      const terms = await as(
        "manager",
        "insert into public.retainer_terms (workspace_id, project_id, effective_from, monthly_minutes, monthly_fee_cents) values ($1, $2, '2026-11-01', 1200, 300000) returning id",
        [f.a.workspaceId, projectId],
      );
      expect(terms).toHaveLength(1);

      const managers = await db.sql(
        "select member_id from public.project_members where project_id = $1 and is_manager",
        [projectId],
      );
      expect(managers.map((r) => r.member_id)).toEqual([f.a.members.manager]);
    });

    it("cannot add a cost rate", async () => {
      await expect(
        as(
          "manager",
          "insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from) values ($1, $2, 'cost', 5000, '2026-01-01')",
          [f.a.workspaceId, f.a.members.member],
        ),
      ).rejects.toThrow(REFUSED);
    });

    it("cannot add a billable member rate", async () => {
      await expect(
        as(
          "manager",
          "insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from) values ($1, $2, 'billable', 5000, '2026-01-01')",
          [f.a.workspaceId, f.a.members.member],
        ),
      ).rejects.toThrow(REFUSED);
    });

    it("cannot edit a project they do not manage", async () => {
      expect(
        await as("manager", "update public.projects set name = 'x' where id = $1 returning id", [f.a.openProjectId]),
      ).toEqual([]);
    });
  });

  // addMemberRate: cost rates come from salaries, so only an owner writes them (migration 0012).
  describe("an admin", () => {
    it("adds a billable rate", async () => {
      const rows = await as(
        "admin",
        "insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from) values ($1, $2, 'billable', 5000, '2026-01-01') returning id",
        [f.a.workspaceId, f.a.members.member],
      );
      expect(rows).toHaveLength(1);
    });

    it("cannot add a cost rate", async () => {
      await expect(
        as(
          "admin",
          "insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from) values ($1, $2, 'cost', 5000, '2026-01-01')",
          [f.a.workspaceId, f.a.members.member],
        ),
      ).rejects.toThrow(REFUSED);
    });
  });

  describe("an owner", () => {
    it("adds a cost rate", async () => {
      const rows = await as(
        "owner",
        "insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from) values ($1, $2, 'cost', 5000, '2026-01-01') returning id",
        [f.a.workspaceId, f.a.members.member],
      );
      expect(rows).toHaveLength(1);
    });
  });
});
