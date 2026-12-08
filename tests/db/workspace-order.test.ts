import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeDb, type TestDb } from "./harness";
import { seedTwoWorkspaces, type Fixture } from "./fixtures";

// Migration 0063: a person's own order for their workspaces.
describe("set_workspace_order", () => {
  let db: TestDb;
  let f: Fixture;
  /** A's member also belongs to B and to a third workspace, C. */
  let me: string;
  const inB = randomUUID();
  const inC = randomUUID();
  const c = randomUUID();

  const order = (user: string) =>
    db.asUser(user, (sql) =>
      sql(
        `select w.slug, p.workspace_position as place
           from public.members m
           join public.workspaces w on w.id = m.workspace_id
           left join public.member_prefs p on p.member_id = m.id
          where m.user_id = auth.uid()
          order by p.workspace_position nulls last, w.name`,
      ),
    );

  beforeAll(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    me = f.a.users.member;
    await db.sql(`
      insert into public.workspaces (id, name, slug) values ('${c}', 'Workspace C', 'c');
      insert into public.members (id, workspace_id, user_id, email, name, role) values
        ('${inB}', '${f.b.workspaceId}', '${me}', 'member@a.example.com', 'A member', 'member'),
        ('${inC}', '${c}', '${me}', 'member@a.example.com', 'A member', 'member');
    `);
  });
  afterAll(async () => {
    await db.close();
  });

  it("has no order until the person sets one", async () => {
    expect(await order(me)).toEqual([
      { slug: "a", place: null },
      { slug: "b", place: null },
      { slug: "c", place: null },
    ]);
  });

  it("saves the person's order, first place first", async () => {
    await db.asUser(me, (sql) => sql("select public.set_workspace_order($1)", [["c", "a", "b"]]));
    expect(await order(me)).toEqual([
      { slug: "c", place: 1 },
      { slug: "a", place: 2 },
      { slug: "b", place: 3 },
    ]);
  });

  it("keeps the person's other settings and replaces an earlier order", async () => {
    await db.asUser(me, (sql) => sql("update public.member_prefs set timer_window_auto = true where member_id = $1", [f.a.members.member]));
    await db.asUser(me, (sql) => sql("select public.set_workspace_order($1)", [["b", "c", "a"]]));
    expect(await order(me)).toEqual([
      { slug: "b", place: 1 },
      { slug: "c", place: 2 },
      { slug: "a", place: 3 },
    ]);
    const rows = await db.asUser(me, (sql) => sql("select timer_window_auto from public.member_prefs where member_id = $1", [f.a.members.member]));
    expect(rows).toEqual([{ timer_window_auto: true }]);
  });

  it("takes the place away from a workspace left out of the list", async () => {
    await db.asUser(me, (sql) => sql("select public.set_workspace_order($1)", [["a"]]));
    expect(await order(me)).toEqual([
      { slug: "a", place: 1 },
      { slug: "b", place: null },
      { slug: "c", place: null },
    ]);
  });

  it("changes nobody else's order", async () => {
    await db.asUser(f.b.userId, (sql) => sql("select public.set_workspace_order($1)", [["b"]]));
    await db.asUser(me, (sql) => sql("select public.set_workspace_order($1)", [["c", "b", "a"]]));
    expect(await order(f.b.userId)).toEqual([{ slug: "b", place: 1 }]);
    expect(await order(f.a.users.owner)).toEqual([{ slug: "a", place: null }]);
  });

  it("refuses a workspace the person is not in, a repeated one and an empty list", async () => {
    await expect(db.asUser(f.b.userId, (sql) => sql("select public.set_workspace_order($1)", [["b", "a"]]))).rejects.toThrow(/no longer in one/);
    await expect(db.asUser(me, (sql) => sql("select public.set_workspace_order($1)", [["a", "a"]]))).rejects.toThrow(/twice/);
    await expect(db.asUser(me, (sql) => sql("select public.set_workspace_order($1)", [[]]))).rejects.toThrow(/at least one/);
    await expect(db.asUser(me, (sql) => sql("select public.set_workspace_order($1)", [["nope"]]))).rejects.toThrow(/no longer in one/);
  });

  it("does not count a workspace the person was archived in", async () => {
    await db.sql(`update public.members set archived_at = now() where id = '${inC}'`);
    await expect(db.asUser(me, (sql) => sql("select public.set_workspace_order($1)", [["a", "c"]]))).rejects.toThrow(/no longer in one/);
    await db.sql(`update public.members set archived_at = null where id = '${inC}'`);
  });

  it("refuses anonymous callers", async () => {
    await expect(db.sql("set role anon; select public.set_workspace_order(array['a'])")).rejects.toThrow(/permission denied/);
    await db.sql("reset role");
  });
});
