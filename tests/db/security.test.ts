import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeDb, type TestDb } from "./harness";
import { seedTwoWorkspaces, type Fixture } from "./fixtures";

type Sql = (query: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

const RLS = /row-level security/;
const DENIED = /permission denied/;

describe("security fixes (0005)", () => {
  let db: TestDb;
  let f: Fixture;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
  });

  afterEach(async () => {
    await db.close();
  });

  /** Inserts a confirmed auth user as the superuser and returns its id. */
  const addUser = async (email: string) => {
    const id = randomUUID();
    await db.sql(
      `insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
       values ($1, $2, now(), '{}')`,
      [id, email],
    );
    return id;
  };

  /** Gives a fixture user a new confirmed email. */
  const setEmail = (userId: string, email: string) =>
    db.sql("update auth.users set email = $1, email_confirmed_at = now() where id = $2", [
      email,
      userId,
    ]);

  const addDomain = (userId: string, ws: string) =>
    db.asUser(userId, (sql) => sql("select public.add_workspace_domain($1) as domain", [ws]));

  const domainsOf = async (ws: string) =>
    (
      await db.sql(
        "select domain from public.workspace_domains where workspace_id = $1 order by domain",
        [ws],
      )
    ).map((r) => r.domain);

  describe("domain auto-join", () => {
    it("an admin adds the domain of their own email", async () => {
      await setEmail(f.a.users.admin, "admin@Example.com");
      const rows = await addDomain(f.a.users.admin, f.a.workspaceId);
      expect(rows[0].domain).toBe("example.com");
      expect(await domainsOf(f.a.workspaceId)).toEqual(["example.com"]);
    });

    it("refuses a public mail domain", async () => {
      await setEmail(f.a.users.admin, "someone@gmail.com"); // a real public mail domain on purpose. private-data-check: allow
      await expect(addDomain(f.a.users.admin, f.a.workspaceId)).rejects.toThrow(
        "Public email domains cannot be used for automatic joining.",
      );
      expect(await domainsOf(f.a.workspaceId)).toEqual([]);
    });

    it("refuses a domain another workspace holds", async () => {
      await setEmail(f.a.users.admin, "admin@example.com");
      await addDomain(f.a.users.admin, f.a.workspaceId);
      const bAdmin = await addUser("boss@EXAMPLE.com");
      await db.sql(
        `insert into public.members (workspace_id, user_id, email, name, role)
         values ($1, $2, 'boss@example.com', 'B admin', 'admin')`,
        [f.b.workspaceId, bAdmin],
      );
      await expect(addDomain(bAdmin, f.b.workspaceId)).rejects.toThrow(
        "Another workspace already uses this domain.",
      );
      expect(await domainsOf(f.b.workspaceId)).toEqual(["b.example.com"]);
    });

    it("refuses a manager and a member", async () => {
      for (const role of ["manager", "member"] as const) {
        await setEmail(f.a.users[role], `${role}@example.com`);
        await expect(addDomain(f.a.users[role], f.a.workspaceId)).rejects.toThrow(/owner or admin/);
      }
      expect(await domainsOf(f.a.workspaceId)).toEqual([]);
    });

    it("refuses an unconfirmed email", async () => {
      await db.sql("update auth.users set email = 'admin@example.com', email_confirmed_at = null where id = $1", [
        f.a.users.admin,
      ]);
      await expect(addDomain(f.a.users.admin, f.a.workspaceId)).rejects.toThrow(/confirmed/);
    });

    it("refuses a direct insert, update or delete by an owner", async () => {
      await expect(
        db.asUser(f.a.users.owner, (sql) =>
          sql("insert into public.workspace_domains (workspace_id, domain) values ($1, 'gmail.com')", [
            f.a.workspaceId,
          ]),
        ),
      ).rejects.toThrow(DENIED);
      await db.sql("insert into public.workspace_domains (workspace_id, domain) values ($1, 'a.example.com')", [
        f.a.workspaceId,
      ]);
      await expect(
        db.asUser(f.a.users.owner, (sql) =>
          sql("update public.workspace_domains set domain = 'gmail.com' where workspace_id = $1", [
            f.a.workspaceId,
          ]),
        ),
      ).rejects.toThrow(DENIED);
      await expect(
        db.asUser(f.a.users.owner, (sql) =>
          sql("delete from public.workspace_domains where workspace_id = $1", [f.a.workspaceId]),
        ),
      ).rejects.toThrow(DENIED);
    });

    it("a domain belongs to at most one workspace, ignoring case", async () => {
      await expect(
        db.sql("insert into public.workspace_domains (workspace_id, domain) values ($1, 'B.Example.com')", [
          f.a.workspaceId,
        ]),
      ).rejects.toThrow(/duplicate key/);
    });

    it("after the add, a user at the domain claims a member row and a user elsewhere does not", async () => {
      await setEmail(f.a.users.admin, "admin@example.com");
      await addDomain(f.a.users.admin, f.a.workspaceId);
      const insider = await addUser("new.person@example.com");
      const outsider = await addUser("new.person@other.example");
      for (const u of [insider, outsider]) {
        await db.asUser(u, (sql) => sql("select public.claim_memberships()"));
      }
      expect(
        await db.sql("select workspace_id, role from public.members where user_id = $1", [insider]),
      ).toEqual([{ workspace_id: f.a.workspaceId, role: "member" }]);
      expect(await db.sql("select id from public.members where user_id = $1", [outsider])).toEqual([]);
    });

    it("an owner or admin removes a domain; a member cannot", async () => {
      await db.sql("insert into public.workspace_domains (workspace_id, domain) values ($1, 'a.example.com')", [
        f.a.workspaceId,
      ]);
      await expect(
        db.asUser(f.a.users.member, (sql) =>
          sql("select public.remove_workspace_domain($1, 'a.example.com')", [f.a.workspaceId]),
        ),
      ).rejects.toThrow(/owner or admin/);
      await db.asUser(f.a.users.admin, (sql) =>
        sql("select public.remove_workspace_domain($1, 'A.Example.com')", [f.a.workspaceId]),
      );
      expect(await domainsOf(f.a.workspaceId)).toEqual([]);
    });

    it("anon cannot call the domain functions", async () => {
      await expect(
        db.sql(`set local role anon; select public.add_workspace_domain('${f.a.workspaceId}');`),
      ).rejects.toThrow(DENIED);
      await expect(
        db.sql(`set local role anon; select public.remove_workspace_domain('${f.a.workspaceId}', 'x');`),
      ).rejects.toThrow(DENIED);
    });
  });

  describe("member login links", () => {
    it("an owner cannot insert a member row with a user_id", async () => {
      const other = await addUser("other@elsewhere.example");
      await expect(
        db.asUser(f.a.users.owner, (sql) =>
          sql(
            `insert into public.members (workspace_id, user_id, email, name, role)
             values ($1, $2, 'other@elsewhere.example', 'Other', 'member')`,
            [f.a.workspaceId, other],
          ),
        ),
      ).rejects.toThrow(/sign-in/);
    });

    it("an owner cannot change a member's user_id, but can still edit the row", async () => {
      const other = await addUser("other@elsewhere.example");
      for (const value of [other, null]) {
        await expect(
          db.asUser(f.a.users.owner, (sql) =>
            sql("update public.members set user_id = $1 where id = $2", [value, f.a.members.member]),
          ),
        ).rejects.toThrow(/sign-in/);
      }
      await db.asUser(f.a.users.owner, (sql) =>
        sql("update public.members set name = 'Renamed' where id = $1", [f.a.members.member]),
      );
      expect(
        await db.sql("select user_id, name from public.members where id = $1", [f.a.members.member]),
      ).toEqual([{ user_id: f.a.users.member, name: "Renamed" }]);
    });

    it("an owner invites an email and claim_memberships links it", async () => {
      await db.asUser(f.a.users.owner, (sql) =>
        sql(
          `insert into public.members (workspace_id, email, name, role)
           values ($1, 'guest@elsewhere.example', 'Guest', 'manager')`,
          [f.a.workspaceId],
        ),
      );
      const guest = await addUser("Guest@Elsewhere.example");
      await db.asUser(guest, (sql) => sql("select public.claim_memberships()"));
      expect(
        await db.sql("select workspace_id, role from public.members where user_id = $1", [guest]),
      ).toEqual([{ workspace_id: f.a.workspaceId, role: "manager" }]);
    });

    it("claim does not link a second row in a workspace where the user already has one", async () => {
      await setEmail(f.a.users.member, "member@new.example.com");
      await db.sql(
        `insert into public.members (workspace_id, email, name, role)
         values ($1, 'member@new.example.com', 'Second', 'admin')`,
        [f.a.workspaceId],
      );
      await db.asUser(f.a.users.member, (sql) => sql("select public.claim_memberships()"));
      expect(
        await db.sql("select role from public.members where user_id = $1", [f.a.users.member]),
      ).toEqual([{ role: "member" }]);
    });

    it("refuses two rows with the same workspace and user, even for the superuser", async () => {
      await expect(
        db.sql(
          `insert into public.members (workspace_id, user_id, email, name, role)
           values ($1, $2, 'second@a.example.com', 'Second', 'member')`,
          [f.a.workspaceId, f.a.users.member],
        ),
      ).rejects.toThrow(/duplicate key/);
    });
  });

  describe("project managers", () => {
    let manager2User: string;
    let manager2: string;
    let otherProject: string;

    beforeEach(async () => {
      const ws = f.a.workspaceId;
      manager2User = randomUUID();
      manager2 = randomUUID();
      otherProject = randomUUID();
      const [t1, t2] = f.a.taskIds;
      await db.sql(`
        insert into auth.users (id, email) values ('${manager2User}', 'manager2@a.example.com');
        insert into public.members (id, workspace_id, user_id, email, name, role)
          values ('${manager2}', '${ws}', '${manager2User}', 'manager2@a.example.com', 'A manager 2', 'manager');
        insert into public.projects (id, workspace_id, client_id, name, type)
          values ('${otherProject}', '${ws}', '${f.a.clientId}', 'A other', 'hourly');
        insert into public.project_tasks (project_id, task_id, workspace_id, billable)
          values ('${otherProject}', '${t1}', '${ws}', true);
        insert into public.project_members (project_id, member_id, workspace_id, is_manager) values
          ('${otherProject}', '${manager2}', '${ws}', true),
          ('${otherProject}', '${f.a.members.member}', '${ws}', false);
        insert into public.project_rates (project_id, workspace_id, rate_cents)
          values ('${otherProject}', '${ws}', 10000);
        insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes, note)
          values ('${ws}', '${f.a.members.member}', '${otherProject}', '${t2}', '2026-03-02', 60, 'x');
      `);
    });

    const asManager = <T>(fn: (sql: Sql) => Promise<T>) => db.asUser(f.a.users.manager, fn);

    const pmRows = (project: string) =>
      db.sql(
        "select member_id, is_manager from public.project_members where project_id = $1 order by member_id",
        [project],
      );

    it("a manager cannot set is_manager, even on a project they manage", async () => {
      await expect(
        asManager((sql) =>
          sql(
            `insert into public.project_members (project_id, member_id, workspace_id, is_manager)
             values ($1, $2, $3, true)`,
            [otherProject, f.a.members.manager, f.a.workspaceId],
          ),
        ),
      ).rejects.toThrow(RLS);
      await expect(
        asManager((sql) =>
          sql(
            `insert into public.project_members (project_id, member_id, workspace_id, is_manager)
             values ($1, $2, $3, true)`,
            [f.a.assignedProjectId, f.a.members.owner, f.a.workspaceId],
          ),
        ),
      ).rejects.toThrow(RLS);
      await expect(
        asManager((sql) =>
          sql(
            "update public.project_members set is_manager = true where project_id = $1 and member_id = $2",
            [f.a.assignedProjectId, f.a.members.member],
          ),
        ),
      ).rejects.toThrow(RLS);
    });

    it("a manager cannot add themselves to another manager's project", async () => {
      await expect(
        asManager((sql) =>
          sql(
            `insert into public.project_members (project_id, member_id, workspace_id, is_manager)
             values ($1, $2, $3, false)`,
            [otherProject, f.a.members.manager, f.a.workspaceId],
          ),
        ),
      ).rejects.toThrow(RLS);
    });

    it("a manager cannot remove or demote a manager row, or change another project's rows", async () => {
      await asManager(async (sql) => {
        await sql("delete from public.project_members where project_id = $1", [otherProject]);
        await sql("update public.project_members set is_manager = false where project_id = $1", [
          f.a.assignedProjectId,
        ]);
      });
      expect(await pmRows(otherProject)).toHaveLength(2);
      expect(
        await db.sql(
          "select is_manager from public.project_members where project_id = $1 and member_id = $2",
          [f.a.assignedProjectId, f.a.members.manager],
        ),
      ).toEqual([{ is_manager: true }]);
    });

    it("a manager who creates a project manages it and adds a member with is_manager false", async () => {
      const rows = await asManager((sql) =>
        sql(
          `insert into public.projects (workspace_id, client_id, name, type)
           values ($1, $2, 'Mine', 'hourly') returning id`,
          [f.a.workspaceId, f.a.clientId],
        ),
      );
      const mine = rows[0].id as string;
      expect(await pmRows(mine)).toEqual([{ member_id: f.a.members.manager, is_manager: true }]);

      await asManager(async (sql) => {
        await sql(
          `insert into public.project_members (project_id, member_id, workspace_id, is_manager)
           values ($1, $2, $3, false)`,
          [mine, f.a.members.member, f.a.workspaceId],
        );
        await sql("update public.projects set name = 'Mine renamed' where id = $1", [mine]);
        await sql(
          "insert into public.project_tasks (project_id, task_id, workspace_id) values ($1, $2, $3)",
          [mine, f.a.taskIds[0], f.a.workspaceId],
        );
        await sql(
          "insert into public.project_rates (project_id, workspace_id, rate_cents) values ($1, $2, 9000)",
          [mine, f.a.workspaceId],
        );
        const check = await sql(
          "select app.manages_project($1) as m, app.can_log_to($1) as l",
          [mine],
        );
        expect(check[0]).toEqual({ m: true, l: true });
      });
      expect(await db.sql("select name from public.projects where id = $1", [mine])).toEqual([
        { name: "Mine renamed" },
      ]);
      expect(await db.asUser(f.a.users.member, (sql) =>
        sql("select app.manages_project($1) as m, app.can_log_to($1) as l", [mine]),
      )).toEqual([{ m: false, l: true }]);
    });

    it("an admin who creates a project is not added to it", async () => {
      const rows = await db.asUser(f.a.users.admin, (sql) =>
        sql(
          `insert into public.projects (workspace_id, client_id, name, type)
           values ($1, $2, 'Admin made', 'hourly') returning id`,
          [f.a.workspaceId, f.a.clientId],
        ),
      );
      expect(await pmRows(rows[0].id as string)).toEqual([]);
    });

    it("a manager cannot edit another project's row, tasks, rates or retainer terms", async () => {
      await asManager(async (sql) => {
        await sql("update public.projects set name = 'Taken' where id = $1", [otherProject]);
        await sql("delete from public.projects where id = $1", [otherProject]);
        await sql("delete from public.project_tasks where project_id = $1", [otherProject]);
        await sql("update public.project_rates set rate_cents = 1 where project_id = $1", [otherProject]);
      });
      expect(await db.sql("select name from public.projects where id = $1", [otherProject])).toEqual([
        { name: "A other" },
      ]);
      expect(
        await db.sql("select count(*)::int as n from public.project_tasks where project_id = $1", [
          otherProject,
        ]),
      ).toEqual([{ n: 1 }]);
      expect(
        await db.sql("select rate_cents from public.project_rates where project_id = $1", [otherProject]),
      ).toEqual([{ rate_cents: 10000 }]);

      const inserts: [string, unknown[]][] = [
        [
          "insert into public.project_tasks (project_id, task_id, workspace_id) values ($1, $2, $3)",
          [otherProject, f.a.taskIds[1], f.a.workspaceId],
        ],
        [
          `insert into public.project_member_rates (project_id, member_id, workspace_id, rate_cents)
           values ($1, $2, $3, 1)`,
          [otherProject, f.a.members.member, f.a.workspaceId],
        ],
        [
          `insert into public.retainer_terms (project_id, workspace_id, effective_from, monthly_minutes)
           values ($1, $2, '2026-01-01', 60)`,
          [otherProject, f.a.workspaceId],
        ],
      ];
      for (const [query, params] of inserts) {
        await expect(asManager((sql) => sql(query, params))).rejects.toThrow(RLS);
      }
    });

    it("an admin sets managers and edits any project", async () => {
      await db.asUser(f.a.users.admin, async (sql) => {
        await sql(
          `insert into public.project_members (project_id, member_id, workspace_id, is_manager)
           values ($1, $2, $3, true)`,
          [otherProject, f.a.members.manager, f.a.workspaceId],
        );
        await sql("update public.project_members set is_manager = false where project_id = $1 and member_id = $2", [
          otherProject,
          manager2,
        ]);
        await sql("update public.projects set name = 'Admin edit' where id = $1", [otherProject]);
        await sql(
          "insert into public.project_tasks (project_id, task_id, workspace_id) values ($1, $2, $3)",
          [otherProject, f.a.taskIds[1], f.a.workspaceId],
        );
        await sql("update public.project_rates set rate_cents = 12000 where project_id = $1", [otherProject]);
        await sql(
          `insert into public.retainer_terms (workspace_id, project_id, effective_from, monthly_minutes)
           values ($1, $2, '2026-01-01', 60)`,
          [f.a.workspaceId, otherProject],
        );
      });
      expect(await pmRows(otherProject)).toEqual(
        [
          { member_id: f.a.members.manager, is_manager: true },
          { member_id: manager2, is_manager: false },
          { member_id: f.a.members.member, is_manager: false },
        ].sort((x, y) => x.member_id.localeCompare(y.member_id)),
      );
      expect(await db.sql("select name from public.projects where id = $1", [otherProject])).toEqual([
        { name: "Admin edit" },
      ]);
      expect(
        await db.sql("select rate_cents from public.project_rates where project_id = $1", [otherProject]),
      ).toEqual([{ rate_cents: 12000 }]);
    });

    it("a manager cannot read time entries of a project they do not manage", async () => {
      const rows = await asManager((sql) =>
        sql("select count(*)::int as n from public.time_entries where project_id = $1", [otherProject]),
      );
      expect(rows[0].n).toBe(0);
    });
  });
});
