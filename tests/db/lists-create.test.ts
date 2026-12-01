// The Projects list query (public.project_list) and the one-step create
// (public.create_project_with_client), migration 0024.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { insertEntry, seedTwoWorkspaces, type Fixture, type Role } from "./fixtures";
import { makeDb, type Row, type TestDb } from "./harness";

let db: TestDb;
let f: Fixture;

beforeEach(async () => {
  db = await makeDb();
  f = await seedTwoWorkspaces(db);
});

afterEach(async () => {
  await db.close();
});

const list = (role: Role, month = "2026-11-15"): Promise<Row[]> =>
  db.asUser(f.a.users[role], (sql) => sql("select * from public.project_list($1, $2)", [f.a.workspaceId, month]));

const create = (role: Role, payload: object): Promise<Record<string, unknown>> =>
  db.asUser(f.a.users[role], async (sql) => {
    const rows = await sql("select public.create_project_with_client($1, $2::jsonb) as r", [f.a.workspaceId, JSON.stringify(payload)]);
    return rows[0].r as Record<string, unknown>;
  });

const counts = async () => {
  const [row] = await db.sql(`select
    (select count(*) from public.clients where workspace_id = '${f.a.workspaceId}')::int as clients,
    (select count(*) from public.projects where workspace_id = '${f.a.workspaceId}')::int as projects,
    (select count(*) from public.retainer_terms where workspace_id = '${f.a.workspaceId}')::int as terms,
    (select count(*) from public.project_members where workspace_id = '${f.a.workspaceId}')::int as people,
    (select count(*) from public.project_tasks where workspace_id = '${f.a.workspaceId}')::int as tasks,
    (select count(*) from public.project_contracts where workspace_id = '${f.a.workspaceId}')::int as contracts`);
  return row;
};

const retainer = (extra: object = {}) => ({
  client: { name: "Example Client Z", website_domain: "example.com" },
  project: { name: "Retainer", type: "retainer" },
  terms: { effective_from: "2027-01-01", monthly_minutes: 1200, monthly_fee_cents: 400000, rollover_months: 0 },
  ...extra,
});

describe("project_list", () => {
  beforeEach(async () => {
    await db.sql(
      `insert into public.retainer_terms (workspace_id, project_id, effective_from, monthly_minutes, monthly_fee_cents)
       values ($1, $2, '2026-01-01', 1200, 500000), ($1, $2, '2027-01-01', 2400, 900000)`,
      [f.a.workspaceId, f.a.assignedProjectId],
    );
    const base = { workspaceId: f.a.workspaceId, taskId: f.a.taskIds[0] };
    await insertEntry(db, { ...base, memberId: f.a.members.member, projectId: f.a.assignedProjectId, date: "2026-11-03", minutes: 90 });
    await insertEntry(db, { ...base, memberId: f.a.members.admin, projectId: f.a.assignedProjectId, date: "2026-11-04", minutes: 30 });
    await insertEntry(db, { ...base, memberId: f.a.members.admin, projectId: f.a.openProjectId, date: "2026-11-20", minutes: 60 });
    await insertEntry(db, { ...base, memberId: f.a.members.admin, projectId: f.a.openProjectId, date: "2026-10-02", minutes: 60 });
  });

  it("gives the owner every project with this month's hours, current terms, last entry and people", async () => {
    const rows = await list("owner");
    expect(rows.map((r) => r.name).sort()).toEqual(["A assigned", "A open"]);
    const assigned = rows.find((r) => r.id === f.a.assignedProjectId)!;
    expect(Number(assigned.month_minutes)).toBe(120);
    expect(assigned.allotted_minutes).toBe(1200);
    expect(Number(assigned.monthly_fee_cents)).toBe(500000);
    expect(assigned.people_count).toBe(2);
    // The manager first, then by name.
    expect((assigned.people as { name: string }[]).map((p) => p.name)).toEqual(["A manager", "A member"]);
    const open = rows.find((r) => r.id === f.a.openProjectId)!;
    expect(Number(open.month_minutes)).toBe(60);
    // Read on November 15, the November 20 entry is ahead of the day: the last entry is October 2 (0025).
    const last = open.last_entry_on as Date;
    expect([last.getUTCFullYear(), last.getUTCMonth() + 1, last.getUTCDate()]).toEqual([2026, 10, 2]);
    const later = (await list("owner", "2026-11-30")).find((r) => r.id === f.a.openProjectId)!;
    const d = later.last_entry_on as Date;
    expect([d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()]).toEqual([2026, 11, 20]);
  });

  it("returns no fee, terms or budget to a member", async () => {
    await db.sql("update public.projects set budget_minutes = 600 where id = $1", [f.a.openProjectId]);
    const rows = await list("member");
    for (const r of rows) {
      expect(r.monthly_fee_cents).toBeNull();
      expect(r.allotted_minutes).toBeNull();
      expect(r.budget_minutes).toBeNull();
    }
    const managerRows = await list("manager");
    expect(managerRows.find((r) => r.id === f.a.openProjectId)!.budget_minutes).toBe(600);
    expect(Number(managerRows.find((r) => r.id === f.a.assignedProjectId)!.monthly_fee_cents)).toBe(500000);
  });

  it("lists to a member only the projects they are assigned to or that are open to everyone", async () => {
    const hidden = randomUUID();
    await db.sql(
      `insert into public.projects (id, workspace_id, client_id, name, type) values ($1, $2, $3, 'A hidden', 'hourly')`,
      [hidden, f.a.workspaceId, f.a.clientId],
    );
    const member = await list("member");
    expect(member.map((r) => r.name).sort()).toEqual(["A assigned", "A open"]);
    expect(member.find((r) => r.id === f.a.assignedProjectId)!.assigned).toBe(true);
    expect(member.find((r) => r.id === f.a.openProjectId)!.assigned).toBe(false);
    const owner = await list("owner");
    expect(owner.map((r) => r.name)).toContain("A hidden");
  });

  it("counts a member's own hours only", async () => {
    const rows = await list("member");
    const assigned = rows.find((r) => r.id === f.a.assignedProjectId)!;
    expect(Number(assigned.month_minutes)).toBe(90);
    expect(Number(assigned.my_month_minutes)).toBe(90);
    expect(assigned.sees_all).toBe(false);
  });

  it("gives a manager every entry on a project they manage", async () => {
    const rows = await list("manager");
    const assigned = rows.find((r) => r.id === f.a.assignedProjectId)!;
    expect(assigned.sees_all).toBe(true);
    expect(Number(assigned.month_minutes)).toBe(120);
    expect(rows.find((r) => r.id === f.a.openProjectId)!.sees_all).toBe(false);
  });

  it("returns nothing for another workspace", async () => {
    const rows = await db.asUser(f.b.userId, (sql) => sql("select * from public.project_list($1, '2026-11-01')", [f.a.workspaceId]));
    expect(rows).toEqual([]);
  });
});

describe("create_project_with_client", () => {
  it("creates a new client, the project, terms, people and tasks for an owner", async () => {
    const r = await create(
      "owner",
      retainer({
        people: [{ member_id: f.a.members.owner, is_manager: false }, { member_id: f.a.members.member, is_manager: true }],
        tasks: [{ task_id: f.a.taskIds[0], billable: true }, { task_id: f.a.taskIds[1], billable: false }],
        project_rate_cents: 15000,
        contract: { starts_on: "2027-01-01", ends_on: "2027-12-31", renewal: "auto", renewal_term_months: 12, notice_days: 60 },
      }),
    );
    expect(r.client_created).toBe(true);
    const [client] = await db.sql("select name, website_domain from public.clients where id = $1", [r.client_id]);
    expect(client).toEqual({ name: "Example Client Z", website_domain: "example.com" });
    const [terms] = await db.sql("select effective_from::text as d, monthly_minutes, monthly_fee_cents::int as fee from public.retainer_terms where project_id = $1", [r.project_id]);
    expect(terms).toEqual({ d: "2027-01-01", monthly_minutes: 1200, fee: 400000 });
    const people = await db.sql("select member_id, is_manager from public.project_members where project_id = $1 order by is_manager", [r.project_id]);
    expect(people).toEqual([
      { member_id: f.a.members.owner, is_manager: false },
      { member_id: f.a.members.member, is_manager: true },
    ]);
    const [tasks] = await db.sql("select count(*)::int as n from public.project_tasks where project_id = $1", [r.project_id]);
    expect(tasks.n).toBe(2);
    const [contract] = await db.sql("select renewal::text, notice_days from public.project_contracts where project_id = $1", [r.project_id]);
    expect(contract).toEqual({ renewal: "auto", notice_days: 60 });
  });

  it("lets an admin create a project for an existing client", async () => {
    const r = await create("admin", { client_id: f.a.clientId, project: { name: "Launch", type: "fixed_fee", budget_minutes: 6000 } });
    expect(r.client_created).toBe(false);
    expect(r.client_id).toBe(f.a.clientId);
  });

  it("makes a manager who creates a project its manager", async () => {
    const r = await create("manager", retainer({ people: [{ member_id: f.a.members.manager, is_manager: false }, { member_id: f.a.members.member, is_manager: false }] }));
    const people = await db.sql("select member_id, is_manager from public.project_members where project_id = $1 order by is_manager desc", [r.project_id]);
    expect(people).toEqual([
      { member_id: f.a.members.manager, is_manager: true },
      { member_id: f.a.members.member, is_manager: false },
    ]);
  });

  it("refuses a manager who marks someone else as a manager, and leaves nothing", async () => {
    const before = await counts();
    await expect(create("manager", retainer({ people: [{ member_id: f.a.members.member, is_manager: true }] }))).rejects.toThrow(
      /Only an owner or admin can change who manages a project/,
    );
    expect(await counts()).toEqual(before);
  });

  it("refuses a member and leaves nothing", async () => {
    const before = await counts();
    await expect(create("member", retainer())).rejects.toThrow(/permission/);
    expect(await counts()).toEqual(before);
  });

  it("refuses a person from another workspace", async () => {
    await expect(
      db.asUser(f.b.userId, (sql) => sql("select public.create_project_with_client($1, $2::jsonb)", [f.a.workspaceId, JSON.stringify(retainer())])),
    ).rejects.toThrow(/permission/);
  });

  it("leaves nothing when a step in the middle fails", async () => {
    const before = await counts();
    // The client and project are written, then an unknown task fails the whole call.
    await expect(create("owner", retainer({ tasks: [{ task_id: randomUUID(), billable: true }] }))).rejects.toThrow(/Choose tasks from this workspace/);
    expect(await counts()).toEqual(before);
    // A contract that ends before it starts fails after the people and tasks are written.
    await expect(
      create(
        "owner",
        retainer({
          people: [{ member_id: f.a.members.owner, is_manager: false }],
          tasks: [{ task_id: f.a.taskIds[0], billable: true }],
          contract: { starts_on: "2027-02-01", ends_on: "2027-01-01", renewal: "manual", notice_days: 30 },
        }),
      ),
    ).rejects.toThrow();
    expect(await counts()).toEqual(before);
  });

  it("refuses a cost rate from a non-owner, and takes none from an owner", async () => {
    const before = await counts();
    for (const role of ["admin", "manager"] as Role[]) {
      await expect(create(role, retainer({ people: [{ member_id: f.a.members.member, is_manager: false, cost_rate_cents: 5000 }] }))).rejects.toThrow(
        /Only an owner can set cost rates/,
      );
    }
    await expect(create("owner", retainer({ cost_rate_cents: 5000 }))).rejects.toThrow(/Team screen/);
    expect(await counts()).toEqual(before);
  });

  it("refuses a retainer without terms and a duplicate client name", async () => {
    await expect(create("owner", { ...retainer(), terms: undefined })).rejects.toThrow(/monthly hours and start month/);
    await expect(create("owner", retainer({ client: { name: "a CLIENT" } }))).rejects.toThrow(/already exists/);
  });

  it("refuses an inactive client", async () => {
    await db.sql("update public.clients set archived_at = now() where id = $1", [f.a.clientId]);
    await expect(create("owner", { client_id: f.a.clientId, project: { name: "X", type: "hourly" } })).rejects.toThrow(/Choose an active client/);
  });

  it("is callable by signed-in people only", async () => {
    const [row] = await db.sql(
      "select has_function_privilege('anon', 'public.create_project_with_client(uuid, jsonb)', 'execute') as anon, has_function_privilege('authenticated', 'public.create_project_with_client(uuid, jsonb)', 'execute') as auth",
    );
    expect(row).toEqual({ anon: false, auth: true });
  });
});
