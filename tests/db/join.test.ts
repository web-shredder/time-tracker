import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { STANDARD_TASKS } from "../../src/domain/tasks/standard";
import { makeDb, type TestDb } from "./harness";


describe("joining workspaces", () => {
  let db: TestDb;
  let wsId: string;

  const addUser = async (
    email: string,
    opts: { confirmed?: boolean; fullName?: string } = {},
  ) => {
    const id = randomUUID();
    await db.sql(
      `insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
       values ($1, $2, $3, $4)`,
      [
        id,
        email,
        opts.confirmed === false ? null : new Date().toISOString(),
        JSON.stringify(opts.fullName ? { full_name: opts.fullName } : {}),
      ],
    );
    return id;
  };

  const claim = (userId: string) =>
    db.asUser(userId, (sql) => sql("select public.claim_memberships()"));

  const membersOf = (userId: string) =>
    db.sql(
      "select workspace_id, role, email, archived_at from public.members where user_id = $1",
      [userId],
    );

  const roleIn = async (userId: string, ws: string) => {
    const rows = await db.asUser(userId, (sql) =>
      sql("select app.role_in($1) as role", [ws]),
    );
    return rows[0].role as string | null;
  };

  beforeEach(async () => {
    db = await makeDb();
    wsId = randomUUID();
    await db.sql(`
      insert into public.workspaces (id, name, slug) values ('${wsId}', 'Agency', 'agency');
      insert into public.workspace_domains (workspace_id, domain) values ('${wsId}', 'agency.example.com');
    `);
  });

  afterEach(async () => {
    await db.close();
  });

  describe("claim_memberships", () => {
    it("links an invited email outside the domains", async () => {
      await db.sql(
        `insert into public.members (workspace_id, email, name, role)
         values ($1, 'Guest@Other.example.org', 'Guest', 'manager')`,
        [wsId],
      );
      const userId = await addUser("guest@other.example.org");
      await claim(userId);
      const rows = await membersOf(userId);
      expect(rows).toHaveLength(1);
      expect(rows[0].role).toBe("manager");
      expect(await roleIn(userId, wsId)).toBe("manager");
    });

    it("creates one member row for a domain match, and a second claim creates none", async () => {
      const userId = await addUser("pat@Agency.Example.com");
      await claim(userId);
      await claim(userId);
      const rows = await db.sql(
        "select user_id, role from public.members where workspace_id = $1",
        [wsId],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toEqual({ user_id: userId, role: "member" });
    });

    it("gives no membership for a non-matching domain", async () => {
      const userId = await addUser("pat@elsewhere.example.com");
      await claim(userId);
      expect(await membersOf(userId)).toHaveLength(0);
      expect(await roleIn(userId, wsId)).toBeNull();
    });

    it("does not match a subdomain or a suffix of the domain", async () => {
      const a = await addUser("a@sub.agency.example.com");
      const b = await addUser("b@notagency.example.com");
      await claim(a);
      await claim(b);
      expect(await membersOf(a)).toHaveLength(0);
      expect(await membersOf(b)).toHaveLength(0);
    });

    it("claims nothing for an unconfirmed email", async () => {
      await db.sql(
        `insert into public.members (workspace_id, email, role) values ($1, 'new@other.example.org', 'member')`,
        [wsId],
      );
      const invited = await addUser("new@other.example.org", { confirmed: false });
      const byDomain = await addUser("new@agency.example.com", { confirmed: false });
      await claim(invited);
      await claim(byDomain);
      expect(await membersOf(invited)).toHaveLength(0);
      expect(await membersOf(byDomain)).toHaveLength(0);
    });

    it("does not re-link an archived member row, and that person gets no access", async () => {
      await db.sql(
        `insert into public.members (workspace_id, email, role, archived_at)
         values ($1, 'gone@agency.example.com', 'admin', now())`,
        [wsId],
      );
      const userId = await addUser("gone@agency.example.com");
      await claim(userId);
      expect(await membersOf(userId)).toHaveLength(0);
      const count = await db.sql(
        "select count(*)::int as n from public.members where workspace_id = $1",
        [wsId],
      );
      expect(count[0].n).toBe(1);
      expect(await roleIn(userId, wsId)).toBeNull();
    });

    it("does not take over a row already linked to another user", async () => {
      const first = await addUser("taken@other.example.org");
      await db.sql(
        `insert into public.members (workspace_id, user_id, email, role) values ($1, $2, 'taken@other.example.org', 'owner')`,
        [wsId, first],
      );
      const second = await addUser("TAKEN@other.example.org");
      await claim(second);
      expect(await membersOf(second)).toHaveLength(0);
    });

    it("is refused for a signed-out caller and for anon", async () => {
      await expect(
        db.sql(
          `set local role anon; select public.claim_memberships();`,
        ),
      ).rejects.toThrow(/permission denied/);
    });
  });

  describe("create_workspace", () => {
    const create = (userId: string, name: string, slug: string) =>
      db.asUser(userId, (sql) =>
        sql("select public.create_workspace($1, $2) as id", [name, slug]),
      );

    it("creates the workspace with one owner and eight default tasks", async () => {
      const userId = await addUser("founder@new.example.com", {
        fullName: "Fran Founder",
      });
      const rows = await create(userId, "New Agency", "new-agency");
      const id = rows[0].id as string;

      const ws = await db.sql("select name, slug from public.workspaces where id = $1", [id]);
      expect(ws).toEqual([{ name: "New Agency", slug: "new-agency" }]);

      const members = await db.sql(
        "select user_id, email, name, role from public.members where workspace_id = $1",
        [id],
      );
      expect(members).toEqual([
        { user_id: userId, email: "founder@new.example.com", name: "Fran Founder", role: "owner" },
      ]);

      const tasks = await db.sql(
        `select name, is_standard, description, task_group from public.tasks
         where workspace_id = $1 order by name`,
        [id],
      );
      // The standard list, with descriptions and groups (src/domain/tasks/standard.ts).
      expect(tasks.map((t) => t.name)).toEqual(STANDARD_TASKS.map((t) => t.name).sort());
      expect(tasks.every((t) => t.is_standard && t.description && t.task_group)).toBe(true);
      expect(await roleIn(userId, id)).toBe("owner");
    });

    it("names the owner from the email's local part when there is no full name", async () => {
      const userId = await addUser("solo.person@new.example.com");
      const rows = await create(userId, "Solo", "solo");
      const m = await db.sql("select name from public.members where workspace_id = $1", [rows[0].id]);
      expect(m[0].name).toBe("solo.person");
    });

    it("refuses reserved and malformed slugs", async () => {
      const userId = await addUser("founder@new.example.com");
      for (const slug of ["w", "api", "auth", "sign-in", "start", "dev", "settings", "admin"]) {
        await expect(create(userId, "X", slug)).rejects.toThrow(/slug/i);
      }
      for (const slug of ["ab", "Upper", "has space", "under_score", "a".repeat(41), "", "dots.no"]) {
        await expect(create(userId, "X", slug)).rejects.toThrow(/slug/i);
      }
      const count = await db.sql("select count(*)::int as n from public.workspaces");
      expect(count[0].n).toBe(1);
    });

    it("refuses a taken slug with a clear message", async () => {
      const userId = await addUser("founder@new.example.com");
      await expect(create(userId, "Copy", "agency")).rejects.toThrow(
        /already taken/,
      );
    });

    it("refuses a blank name", async () => {
      const userId = await addUser("founder@new.example.com");
      await expect(create(userId, "   ", "blank-name")).rejects.toThrow(/name/i);
    });

    it("is refused for anon", async () => {
      await expect(
        db.sql(`set local role anon; select public.create_workspace('X', 'xyz');`),
      ).rejects.toThrow(/permission denied/);
    });
  });
});
