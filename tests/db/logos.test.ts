import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedTwoWorkspaces, type Fixture } from "./fixtures";
import { makeDb, type TestDb } from "./harness";

describe("logos and profile photos", () => {
  let db: TestDb;
  let f: Fixture;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
  });

  afterEach(async () => {
    await db.close();
  });

  it("adds the logo, domain and photo columns", async () => {
    const rows = await db.sql(`
      select table_name, column_name from information_schema.columns
       where table_schema = 'public'
         and (table_name, column_name) in (
           ('clients', 'website_domain'), ('clients', 'logo_path'), ('clients', 'logo_source'),
           ('clients', 'logo_updated_at'), ('workspaces', 'logo_path'), ('workspaces', 'logo_source'),
           ('workspaces', 'logo_updated_at'), ('members', 'avatar_url'))
    `);
    expect(rows).toHaveLength(8);
  });

  it("refuses an implausible website domain and a logo path outside the workspace folder", async () => {
    for (const bad of ["https://example.com", "Example.com", "example.com/about", "localhost", "1.2.3.4"]) {
      await expect(
        db.sql("update public.clients set website_domain = $1 where id = $2", [bad, f.a.clientId]),
      ).rejects.toThrow(/clients_website_domain_check/);
    }
    await db.sql("update public.clients set website_domain = 'example.com' where id = $1", [f.a.clientId]);

    await expect(
      db.sql("update public.clients set logo_path = $1, logo_source = 'uploaded' where id = $2", [
        `${f.b.workspaceId}/${randomUUID()}.png`,
        f.a.clientId,
      ]),
    ).rejects.toThrow(/clients_logo_path_check/);
    await db.sql("update public.clients set logo_path = $1, logo_source = 'fetched' where id = $2", [
      `${f.a.workspaceId}/${randomUUID()}.png`,
      f.a.clientId,
    ]);
  });

  describe("claim_memberships sets the photo and name", () => {
    const addUser = async (meta: Record<string, unknown>, email = `${randomUUID()}@other.example.org`) => {
      const id = randomUUID();
      await db.sql(
        `insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values ($1, $2, now(), $3)`,
        [id, email, JSON.stringify(meta)],
      );
      await db.sql(
        `insert into public.members (workspace_id, email, name, role) values ($1, $2, $3, 'member')`,
        [f.a.workspaceId, email, meta.__name ?? ""],
      );
      return id;
    };
    const claim = (userId: string) => db.asUser(userId, (sql) => sql("select public.claim_memberships()"));
    const memberOf = async (userId: string) =>
      (await db.sql("select name, avatar_url from public.members where user_id = $1", [userId]))[0];

    it("sets avatar_url from avatar_url, and the name when empty", async () => {
      const id = await addUser({ avatar_url: "https://lh3.googleusercontent.com/a/abc=s96-c", full_name: "Pat Example" });
      await claim(id);
      expect(await memberOf(id)).toEqual({ name: "Pat Example", avatar_url: "https://lh3.googleusercontent.com/a/abc=s96-c" });
    });

    it("falls back to picture", async () => {
      const id = await addUser({ picture: "https://lh3.googleusercontent.com/a/pic" });
      await claim(id);
      expect((await memberOf(id)).avatar_url).toBe("https://lh3.googleusercontent.com/a/pic");
    });

    it("ignores a value that is not an https URL", async () => {
      const id = await addUser({ avatar_url: "javascript:alert(1)", picture: "http://example.com/a.png" });
      await claim(id);
      expect((await memberOf(id)).avatar_url).toBeNull();
    });

    it("does not overwrite a name that is not empty", async () => {
      const id = await addUser({ full_name: "From Google", __name: "Set By Admin" });
      await claim(id);
      expect((await memberOf(id)).name).toBe("Set By Admin");
    });

    it("updates the photo on the next sign-in", async () => {
      const id = await addUser({ avatar_url: "https://example.com/one.png" });
      await claim(id);
      await db.sql(
        `update auth.users set raw_user_meta_data = '{"avatar_url":"https://example.com/two.png"}' where id = $1`,
        [id],
      );
      await claim(id);
      expect((await memberOf(id)).avatar_url).toBe("https://example.com/two.png");
    });
  });

  it("a member cannot set another member's avatar_url, or their own", async () => {
    for (const target of [f.a.members.owner, f.a.members.member]) {
      const rows = await db.asUser(f.a.users.member, (sql) =>
        sql("update public.members set avatar_url = 'https://evil.example.com/x.png' where id = $1 returning id", [target]),
      );
      expect(rows).toHaveLength(0);
    }
    const left = await db.sql("select count(*)::int as n from public.members where avatar_url is not null");
    expect(left[0].n).toBe(0);
  });

  it("a manager cannot set an avatar_url either", async () => {
    const rows = await db.asUser(f.a.users.manager, (sql) =>
      sql("update public.members set avatar_url = 'https://evil.example.com/x.png' where id = $1 returning id", [
        f.a.members.member,
      ]),
    );
    expect(rows).toHaveLength(0);
  });

  it("a member cannot set a client's website_domain; a manager can", async () => {
    const asMember = await db.asUser(f.a.users.member, (sql) =>
      sql("update public.clients set website_domain = 'example.com' where id = $1 returning id", [f.a.clientId]),
    );
    expect(asMember).toHaveLength(0);

    const asManager = await db.asUser(f.a.users.manager, (sql) =>
      sql("update public.clients set website_domain = 'example.com' where id = $1 returning id", [f.a.clientId]),
    );
    expect(asManager).toHaveLength(1);

    const crossWorkspace = await db.asUser(f.a.users.owner, (sql) =>
      sql("update public.clients set website_domain = 'example.com' where id = $1 returning id", [f.b.clientId]),
    );
    expect(crossWorkspace).toHaveLength(0);
  });

  it("only owner and admin change the workspace logo", async () => {
    const path = `${f.a.workspaceId}/${randomUUID()}.png`;
    for (const role of ["member", "manager"] as const) {
      const rows = await db.asUser(f.a.users[role], (sql) =>
        sql("update public.workspaces set logo_path = $1, logo_source = 'uploaded' where id = $2 returning id", [
          path,
          f.a.workspaceId,
        ]),
      );
      expect(rows).toHaveLength(0);
    }
    const rows = await db.asUser(f.a.users.admin, (sql) =>
      sql("update public.workspaces set logo_path = $1, logo_source = 'uploaded' where id = $2 returning id", [
        path,
        f.a.workspaceId,
      ]),
    );
    expect(rows).toHaveLength(1);
  });
});
