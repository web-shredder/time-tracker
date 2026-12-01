// Import progress rows (migration 0034): only the workspace's owners read them.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedTwoWorkspaces, type Fixture } from "./fixtures";
import { makeDb, type TestDb } from "./harness";

describe("import runs", () => {
  let db: TestDb;
  let f: Fixture;
  const id = randomUUID();

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    await db.sql(
      `insert into public.import_runs (id, workspace_id, dry_run, phase_kind, phase, step, steps, inserted, updated, skipped)
       values ($1, $2, true, 'write', 'clients', 8, 20, 12, 0, 0)`,
      [id, f.a.workspaceId],
    );
  });

  afterEach(async () => {
    await db.close();
  });

  const read = (role: "owner" | "admin" | "manager" | "member") =>
    db.asUser(f.a.users[role], (sql) => sql(`select phase, step from public.import_runs where id = $1`, [id]));

  it("shows the row to an owner of the workspace", async () => {
    expect(await read("owner")).toEqual([{ phase: "clients", step: 8 }]);
  });

  it("hides it from admins, managers, members and other workspaces", async () => {
    expect(await read("admin")).toEqual([]);
    expect(await read("member")).toEqual([]);
    const other = await db.asUser(f.b.userId, (sql) => sql(`select 1 from public.import_runs`));
    expect(other).toEqual([]);
  });

  it("does not let a person write it", async () => {
    await expect(db.asUser(f.a.users.owner, (sql) => sql(`update public.import_runs set step = 9`))).rejects.toThrow(/permission denied/);
  });
});

describe("import run tracker scope", () => {
  let db: TestDb;
  let f: Fixture;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
  });

  afterEach(async () => {
    await db.close();
  });

  it("claims and updates only the caller's own run in the caller's workspace", async () => {
    const { claimRun, createRun, updateRun } = await import("../../src/server/harvest/run-tracker");
    const q = { query: (sql: string, params: unknown[]) => db.sql(sql, params) };
    const runId = randomUUID();
    await createRun(q, { workspaceId: f.b.workspaceId, memberId: f.b.memberId }, runId, true);

    // Workspace A's owner sends workspace B's run id: nothing is claimed or changed.
    const intruder = { runId, workspaceId: f.a.workspaceId, memberId: f.a.members.owner };
    expect(await claimRun(q, intruder)).toBe(false);
    expect(await updateRun(q, intruder, { step: 9, phase: "clients" })).toBe(0);
    // Same workspace, another person: also nothing.
    expect(await updateRun(q, { runId, workspaceId: f.b.workspaceId, memberId: f.a.members.owner }, { step: 9 })).toBe(0);
    expect(await db.sql(`select step, phase from public.import_runs where id = $1`, [runId])).toEqual([{ step: 0, phase: null }]);

    const owner = { runId, workspaceId: f.b.workspaceId, memberId: f.b.memberId };
    expect(await claimRun(q, owner)).toBe(true);
    expect(await updateRun(q, owner, { step: 3, phase: "projects" })).toBe(1);
    // A run already started cannot be claimed again.
    expect(await claimRun(q, owner)).toBe(false);
  });

  it("shows another workspace's run to nobody in this workspace", async () => {
    const runId = randomUUID();
    await db.sql(`insert into public.import_runs (id, workspace_id, member_id, dry_run) values ($1, $2, $3, true)`, [runId, f.b.workspaceId, f.b.memberId]);
    const seen = await db.asUser(f.a.users.owner, (sql) => sql(`select 1 from public.import_runs where id = $1`, [runId]));
    expect(seen).toEqual([]);
  });
});
