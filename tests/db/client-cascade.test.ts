// Making a client inactive archives its active projects with the client's own timestamp, and making
// it active restores exactly those projects (migration 0014). Owner and admin may always do it; a
// manager only when they manage every project involved; a member never. New entries dated today or
// later on an archived project are refused unless a timer writes them or the import runs.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedTwoWorkspaces, type Fixture, type Role } from "./fixtures";
import { makeDb, type Row, type TestDb } from "./harness";

const MANAGER_REFUSED = /only when you manage all of its active projects/;
const REFUSED = /permission/i;

describe("client inactive cascade", () => {
  let db: TestDb;
  let f: Fixture;
  /** A project of the client archived on its own before the cascade. */
  let oldProjectId: string;
  const OLD_ARCHIVED = "2026-01-05 10:00:00+00";

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    oldProjectId = randomUUID();
    await db.sql(
      `insert into public.projects (id, workspace_id, client_id, name, type, archived_at)
       values ($1, $2, $3, 'A old', 'hourly', $4)`,
      [oldProjectId, f.a.workspaceId, f.a.clientId, OLD_ARCHIVED],
    );
  });

  afterEach(async () => {
    await db.close();
  });

  const setActive = (role: Role, active: boolean, client = f.a.clientId): Promise<number> =>
    db.asUser(f.a.users[role], async (sql) => {
      const rows = await sql("select (public.set_client_active($1, $2) ->> 'projects')::int as n", [client, active]);
      return rows[0].n as number;
    });

  const state = async (): Promise<{ client: Row; projects: Record<string, unknown> }> => {
    const [client] = await db.sql("select archived_at from public.clients where id = $1", [f.a.clientId]);
    const rows = await db.sql("select id, archived_at from public.projects where client_id = $1", [f.a.clientId]);
    return { client, projects: Object.fromEntries(rows.map((r) => [r.id as string, r.archived_at])) };
  };

  const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v);

  it("an owner's cascade gives the client and its active projects one timestamp", async () => {
    expect(await setActive("owner", false)).toBe(2);
    const s = await state();
    expect(s.client.archived_at).not.toBeNull();
    expect(iso(s.projects[f.a.openProjectId])).toBe(iso(s.client.archived_at));
    expect(iso(s.projects[f.a.assignedProjectId])).toBe(iso(s.client.archived_at));
    expect(iso(s.projects[oldProjectId])).toBe(new Date(OLD_ARCHIVED).toISOString());
  });

  it("making the client active restores only the projects archived with it", async () => {
    await setActive("admin", false);
    expect(await setActive("admin", true)).toBe(2);
    const s = await state();
    expect(s.client.archived_at).toBeNull();
    expect(s.projects[f.a.openProjectId]).toBeNull();
    expect(s.projects[f.a.assignedProjectId]).toBeNull();
    expect(iso(s.projects[oldProjectId])).toBe(new Date(OLD_ARCHIVED).toISOString());
  });

  it("a second inactive call changes nothing and returns 0", async () => {
    await setActive("owner", false);
    const before = await state();
    expect(await setActive("owner", false)).toBe(0);
    expect(await state()).toEqual(before);
  });

  it("a manager who manages every active project succeeds", async () => {
    await db.sql(
      `insert into public.project_members (project_id, member_id, workspace_id, is_manager) values ($1, $2, $3, true)`,
      [f.a.openProjectId, f.a.members.manager, f.a.workspaceId],
    );
    expect(await setActive("manager", false)).toBe(2);
    expect(await setActive("manager", true)).toBe(2);
  });

  it("a manager who does not manage every active project is refused and nothing changes", async () => {
    const before = await state();
    await expect(setActive("manager", false)).rejects.toThrow(MANAGER_REFUSED);
    expect(await state()).toEqual(before);
  });

  it("a member is refused", async () => {
    const before = await state();
    await expect(setActive("member", false)).rejects.toThrow(REFUSED);
    expect(await state()).toEqual(before);
  });

  it("a person from another workspace is refused", async () => {
    const before = await state();
    await expect(
      db.asUser(f.b.userId, (sql) => sql("select public.set_client_active($1, false)", [f.a.clientId])),
    ).rejects.toThrow(REFUSED);
    expect(await state()).toEqual(before);
    // An owner of A cannot reach B's client either.
    await expect(setActive("owner", false, f.b.clientId)).rejects.toThrow(REFUSED);
  });

  it("anon cannot call the function", async () => {
    const [row] = await db.sql(
      "select has_function_privilege('anon', 'public.set_client_active(uuid, boolean, boolean)', 'execute') as anon, has_function_privilege('authenticated', 'public.set_client_active(uuid, boolean, boolean)', 'execute') as auth",
    );
    expect(row).toEqual({ anon: false, auth: true });
  });

  it("writes an audit row for each change", async () => {
    await setActive("owner", false);
    await setActive("owner", true);
    const rows = await db.sql(
      "select action, entity, entity_id, actor_member_id, detail from public.audit_log where workspace_id = $1 order by created_at, action desc",
      [f.a.workspaceId],
    );
    expect(rows).toEqual([
      { action: "client_inactive", entity: "clients", entity_id: f.a.clientId, actor_member_id: f.a.members.owner, detail: { projects: 2, clients: 0 } },
      { action: "client_active", entity: "clients", entity_id: f.a.clientId, actor_member_id: f.a.members.owner, detail: { projects: 2, clients: 0 } },
    ]);
  });

  describe("entries on an archived project", () => {
    const today = async () => (await db.sql("select (now() at time zone 'America/Chicago')::date::text as d"))[0].d as string;

    const insertAsMember = (date: string, source = "manual") =>
      db.asUser(f.a.users.member, (sql) =>
        sql(
          `insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes, source)
           values ($1, $2, $3, $4, $5, 30, $6) returning id`,
          [f.a.workspaceId, f.a.members.member, f.a.openProjectId, f.a.taskIds[0], date, source],
        ),
      );

    it("refuses a new entry dated today after the cascade", async () => {
      await setActive("owner", false);
      await expect(insertAsMember(await today())).rejects.toThrow(/project_archived/);
    });

    it("allows the running timer's entry to be written", async () => {
      await setActive("owner", false);
      expect(await insertAsMember(await today(), "timer")).toHaveLength(1);
    });

    it("allows a past-dated entry and keeps past entries", async () => {
      const [past] = await db.sql(
        `insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes, note)
         values ($1, $2, $3, $4, '2026-02-02', 60, 'before') returning id`,
        [f.a.workspaceId, f.a.members.member, f.a.openProjectId, f.a.taskIds[0]],
      );
      await setActive("owner", false);
      expect(await insertAsMember("2026-02-03")).toHaveLength(1);
      const kept = await db.asUser(f.a.users.owner, (sql) => sql("select id from public.time_entries where id = $1", [past.id]));
      expect(kept).toHaveLength(1);
    });

    it("refuses moving an entry onto an archived project for today", async () => {
      const date = await today();
      const [row] = await db.sql(
        `insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes)
         values ($1, $2, $3, $4, $5, 30) returning id`,
        [f.a.workspaceId, f.a.members.member, f.a.assignedProjectId, f.a.taskIds[0], date],
      );
      await db.sql("update public.projects set archived_at = now() where id = $1", [f.a.openProjectId]);
      await expect(
        db.asUser(f.a.users.member, (sql) =>
          sql("update public.time_entries set project_id = $1 where id = $2", [f.a.openProjectId, row.id]),
        ),
      ).rejects.toThrow(/project_archived/);
      // Editing the note of an entry already on an archived project still works.
      await db.sql("update public.projects set archived_at = now() where id = $1", [f.a.assignedProjectId]);
      await db.asUser(f.a.users.member, (sql) => sql("update public.time_entries set note = 'edited' where id = $1", [row.id]));
    });

    it("the import still writes entries on an archived project", async () => {
      await setActive("owner", false);
      const date = await today();
      await db.sql(`
        begin;
        select set_config('app.importing', 'on', true);
        insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes, source, billable)
          values ('${f.a.workspaceId}', '${f.a.members.member}', '${f.a.openProjectId}', '${f.a.taskIds[0]}', '${date}', 30, 'import', true);
        commit;
      `);
      const rows = await db.sql("select id from public.time_entries where source = 'import'");
      expect(rows).toHaveLength(1);
    });
  });
});
