import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeDb, type TestDb } from "./harness";
import { seedTwoWorkspaces, type Fixture } from "./fixtures";

const LAST_OWNER = /at least one owner/;

describe("last owner", () => {
  let db: TestDb;
  let f: Fixture;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
  });

  afterEach(async () => {
    await db.close();
  });

  const asOwner = (query: string, params: unknown[]) =>
    db.asUser(f.a.users.owner, (sql) => sql(query, params));

  it("refuses to demote the only owner", async () => {
    await expect(
      asOwner("update public.members set role = 'admin' where id = $1 returning id", [f.a.members.owner]),
    ).rejects.toThrow(LAST_OWNER);
  });

  it("refuses to archive the only owner", async () => {
    await expect(
      asOwner("update public.members set archived_at = now() where id = $1 returning id", [f.a.members.owner]),
    ).rejects.toThrow(LAST_OWNER);
  });

  it("refuses to delete the only owner", async () => {
    await expect(asOwner("delete from public.members where id = $1 returning id", [f.a.members.owner])).rejects.toThrow(
      LAST_OWNER,
    );
  });

  it("does not count an invited owner who has not signed in", async () => {
    await db.sql(
      `insert into public.members (workspace_id, email, name, role) values ($1, 'new@a.example.com', 'New', 'owner')`,
      [f.a.workspaceId],
    );
    await expect(
      asOwner("update public.members set role = 'admin' where id = $1 returning id", [f.a.members.owner]),
    ).rejects.toThrow(LAST_OWNER);
  });

  it("allows demoting an owner when another active owner remains", async () => {
    await db.sql("update public.members set role = 'owner' where id = $1", [f.a.members.admin]);
    const rows = await asOwner("update public.members set role = 'admin' where id = $1 returning id", [
      f.a.members.owner,
    ]);
    expect(rows).toHaveLength(1);
  });

  it("allows other changes to the only owner", async () => {
    const rows = await asOwner("update public.members set name = 'Renamed' where id = $1 returning id", [
      f.a.members.owner,
    ]);
    expect(rows).toHaveLength(1);
  });

  it("still lets a workspace be deleted", async () => {
    await db.sql("delete from public.workspaces where id = $1", [f.a.workspaceId]);
    const rows = await db.sql("select count(*)::int as n from public.members where workspace_id = $1", [
      f.a.workspaceId,
    ]);
    expect(rows[0].n).toBe(0);
  });
});
