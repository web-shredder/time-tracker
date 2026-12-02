import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeDb, type TestDb } from "./harness";
import { insertEntry, seedTwoWorkspaces, type Fixture } from "./fixtures";

const RLS = /row-level security/;

describe("role rules", () => {
  let db: TestDb;
  let f: Fixture;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    const ws = f.a.workspaceId;
    const m = f.a.members;
    await db.sql(`
      insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from) values
        ('${ws}', '${m.member}', 'billable', 12000, '2026-01-01'),
        ('${ws}', '${m.member}', 'cost', 6000, '2026-01-01');
      insert into public.project_rates (project_id, workspace_id, rate_cents)
        values ('${f.a.openProjectId}', '${ws}', 13000);
      insert into public.project_member_rates (project_id, member_id, workspace_id, rate_cents)
        values ('${f.a.assignedProjectId}', '${m.member}', '${ws}', 15000);
      insert into public.retainer_terms (workspace_id, project_id, effective_from, monthly_minutes, monthly_fee_cents)
        values ('${ws}', '${f.a.assignedProjectId}', '2026-01-01', 600, 300000);
    `);
  });

  afterEach(async () => {
    await db.close();
  });

  const count = async (userId: string, from: string, params: unknown[] = []) => {
    const rows = await db.asUser(userId, (sql) =>
      sql(`select count(*)::int as n from ${from}`, params),
    );
    return rows[0].n as number;
  };

  const entry = (memberId: string, projectId: string, date = "2026-03-02") =>
    insertEntry(db, {
      workspaceId: f.a.workspaceId,
      memberId,
      projectId,
      taskId: f.a.taskIds[0],
      date,
    });

  const insertAs = (userId: string, memberId: string, projectId: string) =>
    db.asUser(userId, (sql) =>
      sql(
        `insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes, note)
         values ($1, $2, $3, $4, '2026-03-03', 30, 'x')`,
        [f.a.workspaceId, memberId, projectId, f.a.taskIds[0]],
      ),
    );

  describe("rates and money", () => {
    it("a member and a manager select zero cost rows, time_entry_money rows and time_entry_costs rows", async () => {
      await entry(f.a.members.member, f.a.assignedProjectId);
      for (const role of ["member", "manager"] as const) {
        const u = f.a.users[role];
        expect(await count(u, "public.member_rates where kind = 'cost'")).toBe(0);
        expect(await count(u, "public.time_entry_money")).toBe(0);
        expect(await count(u, "public.time_entry_costs")).toBe(0);
      }
    });

    it("an admin reads time_entry_money (billable rates) but no cost rows", async () => {
      await entry(f.a.members.member, f.a.assignedProjectId);
      const u = f.a.users.admin;
      expect(await count(u, "public.member_rates where kind = 'cost'")).toBe(0);
      expect(await count(u, "public.member_rates where kind = 'billable'")).toBe(1);
      expect(await count(u, "public.time_entry_money")).toBe(1);
      expect(await count(u, "public.time_entry_costs")).toBe(0);
    });

    it("only an owner reads cost rows and time_entry_costs", async () => {
      await entry(f.a.members.member, f.a.assignedProjectId);
      const u = f.a.users.owner;
      expect(await count(u, "public.member_rates where kind = 'cost'")).toBe(1);
      expect(await count(u, "public.time_entry_money")).toBe(1);
      expect(await count(u, "public.time_entry_costs")).toBe(1);
    });

    it("a member selects zero billable rates, project rates and retainer terms", async () => {
      const u = f.a.users.member;
      expect(await count(u, "public.member_rates")).toBe(0);
      expect(await count(u, "public.project_rates")).toBe(0);
      expect(await count(u, "public.project_member_rates")).toBe(0);
      expect(await count(u, "public.retainer_terms")).toBe(0);
    });

    it("a manager reads billable rates, retainer terms and the rates of the projects they manage only", async () => {
      const u = f.a.users.manager;
      expect(await count(u, "public.member_rates where kind = 'billable'")).toBe(1);
      // The project rate is on the open project, which the manager does not manage (migration 0051).
      expect(await count(u, "public.project_rates")).toBe(0);
      expect(await count(u, "public.project_member_rates")).toBe(1);
      expect(await count(u, "public.retainer_terms")).toBe(1);
    });

    it("a member still reads projects and project_members rows", async () => {
      const u = f.a.users.member;
      expect(await count(u, "public.projects")).toBe(2);
      expect(await count(u, "public.project_members")).toBe(2);
    });

    it("a manager writes rates on a project they manage but not member rates", async () => {
      await db.asUser(f.a.users.manager, (sql) =>
        sql(
          "insert into public.project_rates (project_id, workspace_id, rate_cents) values ($1, $2, 14000)",
          [f.a.assignedProjectId, f.a.workspaceId],
        ),
      );
      const rows = await db.sql(
        "select rate_cents from public.project_rates where project_id = $1",
        [f.a.assignedProjectId],
      );
      expect(rows[0].rate_cents).toBe(14000);
      await expect(
        db.asUser(f.a.users.manager, (sql) =>
          sql(
            `insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from)
             values ($1, $2, 'billable', 1, '2026-02-01')`,
            [f.a.workspaceId, f.a.members.member],
          ),
        ),
      ).rejects.toThrow(RLS);
    });

    it("authenticated cannot write time_entry_money, time_entry_costs or audit_log directly", async () => {
      const id = await entry(f.a.members.member, f.a.assignedProjectId);
      await expect(
        db.asUser(f.a.users.owner, (sql) =>
          sql("update public.time_entry_money set billable_rate_cents = 1 where entry_id = $1", [id]),
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(
        db.asUser(f.a.users.owner, (sql) =>
          sql(
            `insert into public.time_entry_money (entry_id, workspace_id, billable_rate_cents)
             values ($1, $2, 1)`,
            [id, f.a.workspaceId],
          ),
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(
        db.asUser(f.a.users.owner, (sql) =>
          sql("update public.time_entry_costs set cost_rate_cents = 1 where entry_id = $1", [id]),
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(
        db.asUser(f.a.users.owner, (sql) =>
          sql(
            `insert into public.audit_log (workspace_id, actor_member_id, action, entity)
             values ($1, $2, 'x', 'y')`,
            [f.a.workspaceId, f.a.members.owner],
          ),
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(
        db.asUser(f.a.users.owner, (sql) => sql("delete from public.audit_log")),
      ).rejects.toThrow(/permission denied/);
    });
  });

  describe("members and owners", () => {
    it("an admin cannot set role owner", async () => {
      await expect(
        db.asUser(f.a.users.admin, (sql) =>
          sql("update public.members set role = 'owner' where id = $1", [f.a.members.member]),
        ),
      ).rejects.toThrow(RLS);
      await expect(
        db.asUser(f.a.users.admin, (sql) =>
          sql(
            `insert into public.members (workspace_id, email, name, role)
             values ($1, 'new@a.example.com', 'New', 'owner')`,
            [f.a.workspaceId],
          ),
        ),
      ).rejects.toThrow(RLS);
    });

    it("an admin cannot change or remove an owner's row", async () => {
      await db.asUser(f.a.users.admin, async (sql) => {
        await sql("update public.members set name = 'changed' where id = $1", [f.a.members.owner]);
        await sql("delete from public.members where id = $1", [f.a.members.owner]);
      });
      const rows = await db.sql("select name, role from public.members where id = $1", [
        f.a.members.owner,
      ]);
      expect(rows).toEqual([{ name: "A owner", role: "owner" }]);
    });

    it("an admin manages non-owner members, and an owner can make an owner", async () => {
      await db.asUser(f.a.users.admin, (sql) =>
        sql("update public.members set role = 'manager' where id = $1", [f.a.members.member]),
      );
      await db.asUser(f.a.users.owner, (sql) =>
        sql("update public.members set role = 'owner' where id = $1", [f.a.members.admin]),
      );
      const rows = await db.sql(
        "select id, role from public.members where id = any($1) order by role",
        [[f.a.members.member, f.a.members.admin]],
      );
      expect(rows.map((r) => r.role).sort()).toEqual(["manager", "owner"]);
    });

    it("a manager and a member cannot write members", async () => {
      for (const role of ["manager", "member"] as const) {
        await db.asUser(f.a.users[role], (sql) =>
          sql("update public.members set role = 'admin' where id = $1", [f.a.members[role]]),
        );
      }
      const rows = await db.sql(
        "select role from public.members where id = any($1) order by role",
        [[f.a.members.manager, f.a.members.member]],
      );
      expect(rows.map((r) => r.role)).toEqual(["manager", "member"]);
    });

    it("only an owner or admin writes workspaces and month locks; nobody writes domains directly", async () => {
      for (const role of ["manager", "admin"] as const) {
        await expect(
          db.asUser(f.a.users[role], (sql) =>
            sql("insert into public.workspace_domains (workspace_id, domain) values ($1, 'a.example.com')", [
              f.a.workspaceId,
            ]),
          ),
        ).rejects.toThrow(/permission denied/);
      }
      await expect(
        db.asUser(f.a.users.manager, (sql) =>
          sql("insert into public.month_locks (workspace_id, month) values ($1, '2026-01-01')", [
            f.a.workspaceId,
          ]),
        ),
      ).rejects.toThrow(RLS);
      await db.asUser(f.a.users.admin, async (sql) => {
        await sql("insert into public.month_locks (workspace_id, month) values ($1, '2026-01-01')", [
          f.a.workspaceId,
        ]);
        await sql("update public.workspaces set name = 'Renamed' where id = $1", [f.a.workspaceId]);
      });
      const rows = await db.sql("select name from public.workspaces where id = $1", [f.a.workspaceId]);
      expect(rows[0].name).toBe("Renamed");
    });

    it("reopening a month writes an audit_log row", async () => {
      await db.asUser(f.a.users.admin, async (sql) => {
        await sql("insert into public.month_locks (workspace_id, month) values ($1, '2026-01-01')", [
          f.a.workspaceId,
        ]);
        await sql("delete from public.month_locks where workspace_id = $1", [f.a.workspaceId]);
      });
      const rows = await db.sql(
        "select actor_member_id, action from public.audit_log where workspace_id = $1",
        [f.a.workspaceId],
      );
      expect(rows).toEqual([{ actor_member_id: f.a.members.admin, action: "month_reopened" }]);
    });
  });

  describe("clients, projects and tasks", () => {
    it("a manager writes clients, projects, tasks and assignments on managed projects; a member does not", async () => {
      await db.asUser(f.a.users.manager, async (sql) => {
        await sql("insert into public.clients (workspace_id, name) values ($1, 'New client')", [f.a.workspaceId]);
        await sql("update public.tasks set name = 'Planning' where id = $1", [f.a.taskIds[0]]);
        await sql(
          `insert into public.project_members (project_id, member_id, workspace_id)
           values ($1, $2, $3)`,
          [f.a.assignedProjectId, f.a.members.owner, f.a.workspaceId],
        );
      });
      await expect(
        db.asUser(f.a.users.manager, (sql) =>
          sql(
            `insert into public.project_members (project_id, member_id, workspace_id)
             values ($1, $2, $3)`,
            [f.a.openProjectId, f.a.members.member, f.a.workspaceId],
          ),
        ),
      ).rejects.toThrow(RLS);
      await expect(
        db.asUser(f.a.users.member, (sql) =>
          sql("insert into public.clients (workspace_id, name) values ($1, 'x')", [f.a.workspaceId]),
        ),
      ).rejects.toThrow(RLS);
      await expect(
        db.asUser(f.a.users.member, (sql) =>
          sql(
            `insert into public.projects (workspace_id, client_id, name, type)
             values ($1, $2, 'x', 'hourly')`,
            [f.a.workspaceId, f.a.clientId],
          ),
        ),
      ).rejects.toThrow(RLS);
    });
  });

  describe("time entries", () => {
    it("a member reads only their own time_entries", async () => {
      await entry(f.a.members.member, f.a.assignedProjectId);
      await entry(f.a.members.manager, f.a.assignedProjectId);
      await entry(f.a.members.owner, f.a.openProjectId);
      const rows = await db.asUser(f.a.users.member, (sql) =>
        sql("select member_id from public.time_entries"),
      );
      expect(rows).toEqual([{ member_id: f.a.members.member }]);
    });

    it("a manager reads entries on projects they manage and not on others", async () => {
      const managed = await entry(f.a.members.member, f.a.assignedProjectId);
      const own = await entry(f.a.members.manager, f.a.openProjectId);
      await entry(f.a.members.member, f.a.openProjectId);
      await entry(f.a.members.owner, f.a.openProjectId);
      const rows = await db.asUser(f.a.users.manager, (sql) =>
        sql("select id from public.time_entries"),
      );
      expect(rows.map((r) => r.id).sort()).toEqual([managed, own].sort());
    });

    it("an owner and an admin read every entry in the workspace", async () => {
      await entry(f.a.members.member, f.a.assignedProjectId);
      await entry(f.a.members.manager, f.a.openProjectId);
      expect(await count(f.a.users.owner, "public.time_entries")).toBe(2);
      expect(await count(f.a.users.admin, "public.time_entries")).toBe(2);
    });

    it("a member cannot insert an entry for another member", async () => {
      await expect(
        insertAs(f.a.users.member, f.a.members.manager, f.a.openProjectId),
      ).rejects.toThrow(RLS);
    });

    it("a member logs to assigned and open projects only", async () => {
      const unassigned = "00000000-0000-4000-8000-00000000abcd";
      await db.sql(
        `insert into public.projects (id, workspace_id, client_id, name, type)
         values ($1, $2, $3, 'A unassigned', 'hourly')`,
        [unassigned, f.a.workspaceId, f.a.clientId],
      );
      await insertAs(f.a.users.member, f.a.members.member, f.a.assignedProjectId);
      await insertAs(f.a.users.member, f.a.members.member, f.a.openProjectId);
      await expect(
        insertAs(f.a.users.member, f.a.members.member, unassigned),
      ).rejects.toThrow(RLS);
    });

    it("a member cannot move their entry to another member", async () => {
      const id = await entry(f.a.members.member, f.a.assignedProjectId);
      await expect(
        db.asUser(f.a.users.member, (sql) =>
          sql("update public.time_entries set member_id = $1 where id = $2", [f.a.members.manager, id]),
        ),
      ).rejects.toThrow(RLS);
    });

    it("a manager writes another member's entries on a managed project only", async () => {
      await insertAs(f.a.users.manager, f.a.members.member, f.a.assignedProjectId);
      await expect(
        insertAs(f.a.users.manager, f.a.members.member, f.a.openProjectId),
      ).rejects.toThrow(RLS);
    });

    it("an admin writes any entry in the workspace", async () => {
      await insertAs(f.a.users.admin, f.a.members.member, f.a.openProjectId);
      const id = await entry(f.a.members.member, f.a.assignedProjectId);
      await db.asUser(f.a.users.admin, (sql) =>
        sql("delete from public.time_entries where id = $1", [id]),
      );
      expect(await count(f.a.users.admin, "public.time_entries")).toBe(1);
    });
  });

  describe("timers", () => {
    it("a member starts their own timer and reads only their own", async () => {
      await db.sql(
        `insert into public.timers (member_id, workspace_id, project_id, task_id, started_at)
         values ($1, $2, $3, $4, now())`,
        [f.a.members.owner, f.a.workspaceId, f.a.openProjectId, f.a.taskIds[0]],
      );
      await db.asUser(f.a.users.member, (sql) =>
        sql(
          `insert into public.timers (member_id, workspace_id, project_id, task_id, started_at)
           values ($1, $2, $3, $4, now())`,
          [f.a.members.member, f.a.workspaceId, f.a.assignedProjectId, f.a.taskIds[0]],
        ),
      );
      const rows = await db.asUser(f.a.users.member, (sql) =>
        sql("select member_id from public.timers"),
      );
      expect(rows).toEqual([{ member_id: f.a.members.member }]);
      expect(await count(f.a.users.owner, "public.timers")).toBe(2);
    });

    it("nobody starts a timer for another member", async () => {
      await expect(
        db.asUser(f.a.users.owner, (sql) =>
          sql(
            `insert into public.timers (member_id, workspace_id, project_id, task_id, started_at)
             values ($1, $2, $3, $4, now())`,
            [f.a.members.member, f.a.workspaceId, f.a.openProjectId, f.a.taskIds[0]],
          ),
        ),
      ).rejects.toThrow(RLS);
    });
  });

  describe("archived member", () => {
    it("has no access", async () => {
      await entry(f.a.members.member, f.a.assignedProjectId);
      await db.sql("update public.members set archived_at = now() where id = $1", [f.a.members.member]);
      const u = f.a.users.member;
      expect(await count(u, "public.workspaces")).toBe(0);
      expect(await count(u, "public.members")).toBe(0);
      expect(await count(u, "public.clients")).toBe(0);
      expect(await count(u, "public.projects")).toBe(0);
      expect(await count(u, "public.time_entries")).toBe(0);
      await expect(
        insertAs(u, f.a.members.member, f.a.openProjectId),
      ).rejects.toThrow(RLS);
    });
  });
});
