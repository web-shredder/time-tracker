// Changing a project's type (migration 0037): owner and admin, between retainer, fixed fee and
// hourly only; a manager who may edit the project still cannot change its type.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedTwoWorkspaces, type Fixture, type Role } from "./fixtures";
import { makeDb, type TestDb } from "./harness";

describe("project type changes", () => {
  let db: TestDb;
  let f: Fixture;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
  });

  afterEach(async () => {
    await db.close();
  });

  const change = (role: Role, type: string, project = f.a.assignedProjectId) =>
    db.asUser(f.a.users[role], (sql) => sql(`update public.projects set type = $1 where id = $2 returning type::text as type`, [type, project]));

  it("lets an owner or admin change a client-work project's type", async () => {
    expect(await change("owner", "hourly")).toEqual([{ type: "hourly" }]);
    expect(await change("admin", "fixed_fee")).toEqual([{ type: "fixed_fee" }]);
  });

  it("refuses a manager of the project, who may still rename it", async () => {
    await expect(change("manager", "hourly")).rejects.toThrow(/Only an owner or admin/);
    const renamed = await db.asUser(f.a.users.manager, (sql) => sql(`update public.projects set name = 'Renamed' where id = $1 returning name`, [f.a.assignedProjectId]));
    expect(renamed).toEqual([{ name: "Renamed" }]);
  });

  it("keeps internal and time off out of type changes", async () => {
    await expect(change("owner", "internal")).rejects.toThrow(/Only a retainer, fixed-fee or hourly project/);
  });

  it("does not check a job without a signed-in user", async () => {
    await db.sql(`update public.projects set type = 'internal' where id = $1`, [f.a.openProjectId]);
    const rows = await db.sql(`select type::text as type from public.projects where id = $1`, [f.a.openProjectId]);
    expect(rows).toEqual([{ type: "internal" }]);
  });
});
