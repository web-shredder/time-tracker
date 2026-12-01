// Invitation emails (migration 0043): only the server, with the service role, writes
// invitation_sends; owners, admins and managers read their workspace's rows; members and other
// workspaces read nothing.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedTwoWorkspaces, type Fixture } from "./fixtures";
import { makeDb, type TestDb } from "./harness";

describe("invitation_sends", () => {
  let db: TestDb;
  let f: Fixture;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    await db.sql(
      `insert into public.invitation_sends (workspace_id, member_id, email, sent_by, status, idempotency_key)
       values ($1, $2, 'member@a.example.com', $3, 'sent', 'invite-k1')`,
      [f.a.workspaceId, f.a.members.member, f.a.members.owner],
    );
  });

  afterEach(async () => {
    await db.close();
  });

  const read = (userId: string) => db.asUser(userId, (sql) => sql("select email::text as email from public.invitation_sends"));

  it("is read by owners, admins and managers of the workspace", async () => {
    for (const role of ["owner", "admin", "manager"] as const) {
      expect(await read(f.a.users[role])).toEqual([{ email: "member@a.example.com" }]);
    }
  });

  it("is not read by members or by another workspace", async () => {
    expect(await read(f.a.users.member)).toEqual([]);
    expect(await read(f.b.userId)).toEqual([]);
  });

  it("refuses every write from a signed-in role, owners included", async () => {
    await expect(
      db.asUser(f.a.users.owner, (sql) =>
        sql(
          `insert into public.invitation_sends (workspace_id, member_id, email, status, idempotency_key) values ($1, $2, 'x@example.com', 'sent', 'k2')`,
          [f.a.workspaceId, f.a.members.member],
        ),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(db.asUser(f.a.users.owner, (sql) => sql(`update public.invitation_sends set status = 'failed'`))).rejects.toThrow(/permission denied/);
    await expect(db.asUser(f.a.users.admin, (sql) => sql(`delete from public.invitation_sends`))).rejects.toThrow(/permission denied/);
  });

  it("refuses an unknown status and goes with the member", async () => {
    await expect(db.sql(`update public.invitation_sends set status = 'maybe'`)).rejects.toThrow(/status_check/);
    await db.sql(`delete from public.members where id = $1`, [f.a.members.member]);
    expect(await db.sql(`select count(*)::int as n from public.invitation_sends`)).toEqual([{ n: 0 }]);
  });

  describe("reserve_invitation_send", () => {
    const reserve = (opts: { member?: string; by?: string | null; admin?: boolean; person?: number; ws?: number; inviter?: number; install?: number } = {}) =>
      db.sql(
        `select id, refusal from public.reserve_invitation_send($1, $2, 'x@example.com', null, $3, 'k', $4, $5, $6, $7, $8)`,
        [f.a.workspaceId, opts.member ?? f.a.members.admin, opts.by === undefined ? "owner@a.example.com" : opts.by, opts.admin ?? false, opts.person ?? 10, opts.ws ?? 20, opts.inviter ?? 30, opts.install ?? 300],
      );

    it("sends only on an invitation-only installation, for an owner on the creators list, or for an installation admin", async () => {
      expect(await reserve()).toEqual([{ id: null, refusal: "not_allowed" }]);
      expect((await reserve({ admin: true }))[0].id).toEqual(expect.any(String));
      await db.sql(`insert into app.workspace_creators (email) values ('owner@a.example.com')`);
      expect((await reserve({ member: f.a.members.manager }))[0].id).toEqual(expect.any(String));
      await db.sql(`delete from app.workspace_creators`);
      await db.sql(`update app.install_settings set workspace_creation = 'invite'`);
      expect((await reserve({ member: f.a.members.member }))[0].refusal).toBe("person");
    });

    it("refuses past each limit, counting the rows it inserted", async () => {
      await db.sql(`update app.install_settings set workspace_creation = 'invite'`);
      expect((await reserve())[0].refusal).toBeNull();
      expect(await reserve()).toEqual([{ id: null, refusal: "person" }]);
      expect((await reserve({ member: f.a.members.manager, ws: 2 }))[0].refusal).toBe("workspace");
      expect((await reserve({ member: f.a.members.manager, inviter: 1 }))[0].refusal).toBe("inviter");
      expect((await reserve({ member: f.a.members.manager, by: "other@a.example.com", install: 2 }))[0].refusal).toBe("installation");
      expect((await reserve({ member: f.a.members.manager, by: "other@a.example.com" }))[0].refusal).toBeNull();
      expect(await db.sql(`select count(*)::int as n from public.invitation_sends where status = 'sending'`)).toEqual([{ n: 2 }]);
    });

    it("is for the service role only, and the Installation page's counts for installation admins only", async () => {
      await expect(
        db.asUser(f.a.users.owner, (sql) =>
          sql(`select * from public.reserve_invitation_send($1, $2, 'x@example.com', null, null, 'k', true, 10, 20, 30, 300)`, [f.a.workspaceId, f.a.members.admin]),
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(db.asUser(f.a.users.owner, (sql) => sql(`select * from public.install_invitation_counts()`))).rejects.toThrow();
    });
  });
});
