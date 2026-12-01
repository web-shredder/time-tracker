// Parent clients (migration 0028): one level deep, same workspace, only owners and admins set a
// parent; set_client_active's choice to take the children along, with its counts; and the report
// roll-up, whose parent totals equal the parent's own figures plus its children's.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rollUpToParents } from "../../src/domain/groups/rollup";
import { seedTwoWorkspaces, type Fixture, type Role } from "./fixtures";
import { makeDb, type TestDb } from "./harness";

describe("parent clients", () => {
  let db: TestDb;
  let f: Fixture;
  let ws: string;
  const agency = randomUUID();
  const brandA = randomUUID();
  const brandB = randomUUID();
  const loose = randomUUID();
  const proj = { agency: randomUUID(), a: randomUUID(), b: randomUUID(), bOld: randomUUID() };
  const OLD = "2026-01-05 10:00:00+00";

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    ws = f.a.workspaceId;
    await db.sql(`
      insert into public.clients (id, workspace_id, name) values
        ('${agency}', '${ws}', 'Agency'), ('${brandA}', '${ws}', 'Brand A'), ('${brandB}', '${ws}', 'Brand B'), ('${loose}', '${ws}', 'Loose');
      update public.clients set parent_id = '${agency}' where id in ('${brandA}', '${brandB}');
      insert into public.projects (id, workspace_id, client_id, name, type, archived_at) values
        ('${proj.agency}', '${ws}', '${agency}', 'Agency retainer', 'retainer', null),
        ('${proj.a}', '${ws}', '${brandA}', 'Brand A retainer', 'retainer', null),
        ('${proj.b}', '${ws}', '${brandB}', 'Brand B launch', 'fixed_fee', null),
        ('${proj.bOld}', '${ws}', '${brandB}', 'Brand B old', 'hourly', '${OLD}');
    `);
  });

  afterEach(async () => {
    await db.close();
  });

  const as = <T>(role: Role, fn: (sql: (q: string, p?: unknown[]) => Promise<Record<string, unknown>[]>) => Promise<T>) =>
    db.asUser(f.a.users[role], fn);

  const setActive = (role: Role, client: string, active: boolean, children: boolean) =>
    as(role, async (sql) => {
      const [row] = await sql(`select public.set_client_active($1, $2, $3) as r`, [client, active, children]);
      return row.r as { projects: number; clients: number };
    });

  const archived = async () =>
    Object.fromEntries(
      (await db.sql(`select id, archived_at is not null as a from public.clients where workspace_id = $1 union all
        select id, archived_at is not null from public.projects where workspace_id = $1`, [ws])).map((r) => [r.id as string, r.a]),
    );

  describe("rules", () => {
    it("a child cannot be a parent, and a parent cannot become a child", async () => {
      await expect(db.sql(`update public.clients set parent_id = $1 where id = $2`, [brandA, loose])).rejects.toThrow(
        /child client cannot be a parent/i,
      );
      await expect(db.sql(`update public.clients set parent_id = $1 where id = $2`, [loose, agency])).rejects.toThrow(
        /has child clients/i,
      );
    });

    it("a client cannot be its own parent", async () => {
      await expect(db.sql(`update public.clients set parent_id = id where id = $1`, [loose])).rejects.toThrow();
    });

    it("a parent must be in the same workspace", async () => {
      await expect(db.sql(`update public.clients set parent_id = $1 where id = $2`, [f.b.clientId, loose])).rejects.toThrow();
    });

    it("only owners and admins set or clear a parent; every member reads it", async () => {
      for (const role of ["owner", "admin"] as Role[]) {
        await as(role, (sql) => sql(`update public.clients set parent_id = $1 where id = $2`, [agency, loose]));
        await as(role, (sql) => sql(`update public.clients set parent_id = null where id = $1`, [loose]));
      }
      await expect(as("manager", (sql) => sql(`update public.clients set parent_id = $1 where id = $2`, [agency, loose]))).rejects.toThrow(
        /Only an owner or admin/,
      );
      // A manager still renames clients, which leaves the parent alone.
      await as("manager", (sql) => sql(`update public.clients set name = 'Brand A2' where id = $1`, [brandA]));
      const rows = await as("member", (sql) => sql(`select parent_id from public.clients where id = $1`, [brandA]));
      expect(rows[0].parent_id).toBe(agency);
    });

    it("deleting a parent leaves its children as top-level clients", async () => {
      await db.sql(`delete from public.projects where client_id = $1`, [agency]);
      await db.sql(`delete from public.clients where id = $1`, [agency]);
      const rows = await db.sql(`select parent_id from public.clients where id in ($1, $2)`, [brandA, brandB]);
      expect(rows.map((r) => r.parent_id)).toEqual([null, null]);
    });
  });

  describe("making a parent inactive and active", () => {
    it("without the children changes the parent and its own projects only", async () => {
      expect(await setActive("owner", agency, false, false)).toEqual({ projects: 1, clients: 0 });
      const s = await archived();
      expect([s[agency], s[proj.agency], s[brandA], s[proj.a], s[brandB], s[proj.b]]).toEqual([true, true, false, false, false, false]);
    });

    it("with the children makes them and their active projects inactive, and counts them", async () => {
      expect(await setActive("admin", agency, false, true)).toEqual({ projects: 3, clients: 2 });
      const s = await archived();
      expect([s[agency], s[brandA], s[brandB], s[proj.agency], s[proj.a], s[proj.b]]).toEqual([true, true, true, true, true, true]);
    });

    it("making the parent active can restore exactly the children made inactive with it", async () => {
      // Brand B was made inactive on its own first; it stays inactive.
      await setActive("owner", brandB, false, false);
      await setActive("owner", agency, false, true);
      expect(await setActive("owner", agency, true, true)).toEqual({ projects: 2, clients: 1 });
      const s = await archived();
      expect([s[agency], s[brandA], s[proj.agency], s[proj.a]]).toEqual([false, false, false, false]);
      expect([s[brandB], s[proj.b], s[proj.bOld]]).toEqual([true, true, true]);
    });

    it("making the parent active without the children leaves them inactive", async () => {
      await setActive("owner", agency, false, true);
      expect(await setActive("owner", agency, true, false)).toEqual({ projects: 1, clients: 0 });
      const s = await archived();
      expect([s[agency], s[brandA], s[brandB]]).toEqual([false, true, true]);
    });

    it("a manager needs to manage every project the change touches, children included", async () => {
      await db.sql(`insert into public.project_members (project_id, member_id, workspace_id, is_manager) values ($1, $2, $3, true)`, [
        proj.agency,
        f.a.members.manager,
        ws,
      ]);
      expect(await setActive("manager", agency, false, false)).toEqual({ projects: 1, clients: 0 });
      await setActive("owner", agency, true, false);
      await expect(setActive("manager", agency, false, true)).rejects.toThrow(/manage all of its active projects/);
    });

    it("a member cannot call it", async () => {
      await expect(setActive("member", agency, false, true)).rejects.toThrow(/permission/i);
    });

    it("two calls with two arguments keep working", async () => {
      const r = await as("owner", (sql) => sql(`select public.set_client_active($1, false) as r`, [loose]));
      expect(r[0].r).toEqual({ projects: 0, clients: 0 });
    });
  });

  describe("roll-up", () => {
    it("a parent row totals its own figures and its children's, and keeps the children under it", () => {
      type F = { minutes: number; fees: number | null; cost: number | null };
      const rows: { key: string; label: string; figures: F }[] = [
        { key: agency, label: "Agency", figures: { minutes: 120, fees: 1000, cost: null } },
        { key: brandA, label: "Brand A", figures: { minutes: 300, fees: 2500, cost: 800 } },
        { key: brandB, label: "Brand B", figures: { minutes: 60, fees: null, cost: 100 } },
        { key: loose, label: "Loose", figures: { minutes: 45, fees: 400, cost: null } },
      ];
      const parentOf = new Map([
        [brandA, agency],
        [brandB, agency],
      ]);
      const rolled = rollUpToParents(rows, parentOf, new Map([[agency, "Agency"]]));
      expect(rolled.map((r) => [r.label, r.figures, r.children.map((c) => c.label)])).toEqual([
        ["Agency", { minutes: 480, fees: 3500, cost: 900 }, ["Agency", "Brand A", "Brand B"]],
        ["Loose", { minutes: 45, fees: 400, cost: null }, []],
      ]);
    });

    it("a parent with no figures of its own still gets a row for its children", () => {
      const rolled = rollUpToParents(
        [{ key: brandA, label: "Brand A", figures: { minutes: 30 } }],
        new Map([[brandA, agency]]),
        new Map([[agency, "Agency"]]),
      );
      expect(rolled).toEqual([
        {
          key: agency,
          label: "Agency",
          figures: { minutes: 30 },
          children: [{ key: brandA, label: "Brand A", figures: { minutes: 30 } }],
        },
      ]);
    });
  });
});
