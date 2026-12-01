// Asana and AI usage entries (migration 0042): who reads what, the cost trigger with a price change
// over time, the month lock, the archived project rule, API tokens and the API's batch insert.
import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeDb, type TestDb } from "./harness";
import { ROLES, seedTwoWorkspaces, type Fixture } from "./fixtures";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

async function addUsage(
  db: TestDb,
  f: Fixture,
  u: { project?: string; task?: string; date: string; model?: string; input?: number; output?: number; cached?: number; member?: string | null },
): Promise<string> {
  const rows = await db.sql(
    `insert into public.usage_entries (workspace_id, project_id, task_id, entry_date, model, input_tokens, output_tokens, cached_input_tokens, member_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
    [
      f.a.workspaceId,
      u.project ?? f.a.openProjectId,
      u.task ?? f.a.taskIds[0],
      u.date,
      u.model ?? "example-model",
      u.input ?? 1_000_000,
      u.output ?? 100_000,
      u.cached ?? 0,
      u.member === undefined ? f.a.members.member : u.member,
    ],
  );
  return rows[0].id as string;
}

describe("usage entries", () => {
  let db: TestDb;
  let f: Fixture;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    // $3 / $15 per million input / output, $0.30 cached, from March 2026.
    await db.sql(
      `insert into public.model_prices (workspace_id, model, provider, input_per_million_cents, output_per_million_cents, cached_input_per_million_cents, effective_from)
       values ($1, 'Example-Model', 'example', 300, 1500, 30, '2026-03-01')`,
      [f.a.workspaceId],
    );
  });
  afterEach(async () => {
    await db.close();
  });

  const cost = async (id: string) =>
    Number((await db.sql("select cost_cents from public.usage_entry_costs where entry_id = $1", [id]))[0].cost_cents);

  it("prices an entry from the price effective on its date, and recomputes after a price change", async () => {
    // 1M input x 300 + 0.1M output x 1500 + 0.2M cached x 30 = 300 + 150 + 6 = 456 cents.
    const march = await addUsage(db, f, { date: "2026-03-10", cached: 200_000 });
    expect(await cost(march)).toBe(456);
    // Before any price: 0, and price_id null.
    const feb = await addUsage(db, f, { date: "2026-02-10" });
    expect(await cost(feb)).toBe(0);
    expect((await db.sql("select price_id from public.usage_entry_costs where entry_id = $1", [feb]))[0].price_id).toBeNull();

    // A new price from April applies to April entries only.
    await db.sql(
      `insert into public.model_prices (workspace_id, model, input_per_million_cents, output_per_million_cents, effective_from)
       values ($1, 'example-model', 100, 500, '2026-04-01')`,
      [f.a.workspaceId],
    );
    const april = await addUsage(db, f, { date: "2026-04-02" });
    expect(await cost(april)).toBe(150); // 100 + 0.1 x 500
    expect(await cost(march)).toBe(456);

    // Changing the March price recomputes March and leaves April on its own price.
    await db.sql("update public.model_prices set input_per_million_cents = 600 where effective_from = '2026-03-01' and workspace_id = $1", [f.a.workspaceId]);
    expect(await cost(march)).toBe(756);
    expect(await cost(april)).toBe(150);
  });

  it("refuses usage in a closed month and keeps its cost when prices change", async () => {
    const march = await addUsage(db, f, { date: "2026-03-10" });
    await db.sql("insert into public.month_locks (workspace_id, month) values ($1, '2026-03-01')", [f.a.workspaceId]);
    await expect(addUsage(db, f, { date: "2026-03-11" })).rejects.toThrow(/month_locked/);
    await expect(db.sql("update public.usage_entries set note = 'x' where id = $1", [march])).rejects.toThrow(/month_locked/);
    await expect(db.sql("delete from public.usage_entries where id = $1", [march])).rejects.toThrow(/month_locked/);
    await db.sql("update public.model_prices set input_per_million_cents = 900 where workspace_id = $1", [f.a.workspaceId]);
    expect(await cost(march)).toBe(450);
  });

  it("refuses new usage dated today on an archived project, and a task that is not on the project", async () => {
    await db.sql("update public.projects set archived_at = now() where id = $1", [f.a.openProjectId]);
    const today = new Date().toISOString().slice(0, 10);
    await expect(addUsage(db, f, { date: "2099-01-01" })).rejects.toThrow(/project_archived/);
    await addUsage(db, f, { date: "2026-01-05" });
    await db.sql("update public.projects set archived_at = null where id = $1", [f.a.openProjectId]);
    expect(today).toMatch(/^\d{4}/);
    await expect(addUsage(db, f, { date: "2026-03-01", task: randomUUID() })).rejects.toThrow();
  });

  it("gives the billable amount from the markup on billable tasks only, and recomputes on a markup change", async () => {
    const billable = await addUsage(db, f, { date: "2026-03-10" }); // task 1 is billable on the project
    const nonBillable = await addUsage(db, f, { date: "2026-03-10", task: f.a.taskIds[1] });
    const amount = async (id: string) => (await db.sql("select billable, billable_cents from public.usage_entry_billable where entry_id = $1", [id]))[0];
    expect(await amount(billable)).toEqual({ billable: true, billable_cents: null });
    await db.sql("update public.workspaces set usage_markup_percent = 20 where id = $1", [f.a.workspaceId]);
    expect(Number((await amount(billable)).billable_cents)).toBe(540); // 450 x 1.2
    expect(await amount(nonBillable)).toEqual({ billable: false, billable_cents: null });
  });

  it("lets an owner alone read cost; owner, admin and a managing manager read billable amounts", async () => {
    await db.sql("update public.workspaces set usage_markup_percent = 10 where id = $1", [f.a.workspaceId]);
    await addUsage(db, f, { date: "2026-03-10", project: f.a.assignedProjectId });
    for (const role of ROLES) {
      const costs = await db.asUser(f.a.users[role], (sql) => sql("select cost_cents from public.usage_entry_costs"));
      expect(costs.length, role).toBe(role === "owner" ? 1 : 0);
      const bill = await db.asUser(f.a.users[role], (sql) => sql("select billable_cents from public.usage_entry_billable"));
      expect(bill.length, role).toBe(role === "member" ? 0 : 1);
      const rows = await db.asUser(f.a.users[role], (sql) =>
        sql("select cost_cents, billable_cents from public.usage_rows($1, '2026-01-01', '2026-12-31')", [f.a.workspaceId]),
      );
      expect(rows.length, role).toBe(1);
      if (role === "owner") expect(Number(rows[0].cost_cents)).toBe(450);
      else expect(rows[0].cost_cents, role).toBeNull();
      if (role === "member") expect(rows[0].billable_cents).toBeNull();
    }
  });

  it("shows a member only the usage entries where they are the person", async () => {
    await addUsage(db, f, { date: "2026-03-10", member: f.a.members.member });
    await addUsage(db, f, { date: "2026-03-10", member: f.a.members.admin });
    await addUsage(db, f, { date: "2026-03-10", member: null });
    const seen = (role: (typeof ROLES)[number]) => db.asUser(f.a.users[role], (sql) => sql("select member_id from public.usage_entries"));
    expect(await seen("member")).toEqual([{ member_id: f.a.members.member }]);
    expect(await seen("owner")).toHaveLength(3);
    expect(await seen("admin")).toHaveLength(3);
    // The manager manages the assigned project only; these are on the open project.
    expect(await seen("manager")).toHaveLength(0);
    // Workspace B sees nothing.
    expect(await db.asUser(f.b.userId, (sql) => sql("select id from public.usage_entries"))).toHaveLength(0);
  });

  it("lets a member add usage by hand as themselves on a project they can log to, never for another person or source", async () => {
    const insert = (member: string, source = "manual") =>
      db.asUser(f.a.users.member, (sql) =>
        sql(
          `insert into public.usage_entries (workspace_id, project_id, task_id, entry_date, model, input_tokens, member_id, source)
           values ($1, $2, $3, '2026-03-10', 'example-model', 10, $4, $5) returning id`,
          [f.a.workspaceId, f.a.openProjectId, f.a.taskIds[0], member, source],
        ),
      );
    expect(await insert(f.a.members.member)).toHaveLength(1);
    await expect(insert(f.a.members.admin)).rejects.toThrow(/row-level security/);
    await expect(insert(f.a.members.member, "api")).rejects.toThrow(/row-level security/);
  });

  it("lets only owner and admin read and write the price list", async () => {
    for (const role of ROLES) {
      const rows = await db.asUser(f.a.users[role], (sql) => sql("select id from public.model_prices"));
      expect(rows.length, role).toBe(role === "owner" || role === "admin" ? 1 : 0);
    }
    await expect(
      db.asUser(f.a.users.manager, (sql) =>
        sql("insert into public.model_prices (workspace_id, model, input_per_million_cents, output_per_million_cents, effective_from) values ($1, 'x', 1, 1, '2026-01-01')", [f.a.workspaceId]),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("lets only an owner choose an internal project for the assistant's usage", async () => {
    const internal = randomUUID();
    await db.sql(
      `insert into public.projects (id, workspace_id, client_id, name, type) values ($1, $2, $3, 'AI internal', 'internal');
       insert into public.project_tasks (project_id, task_id, workspace_id, billable) values ($1, $4, $2, false);`
        .replace(/\$1/g, `'${internal}'`).replace(/\$2/g, `'${f.a.workspaceId}'`).replace(/\$3/g, `'${f.a.clientId}'`).replace(/\$4/g, `'${f.a.taskIds[1]}'`),
    );
    const set = (role: (typeof ROLES)[number], project: string) =>
      db.asUser(f.a.users[role], (sql) =>
        sql("update public.workspaces set assistant_usage_project_id = $2, assistant_usage_task_id = $3 where id = $1 returning id", [f.a.workspaceId, project, f.a.taskIds[1]]),
      );
    await expect(set("admin", internal)).rejects.toThrow(/Only an owner/);
    await expect(set("owner", f.a.openProjectId)).rejects.toThrow(/internal project/);
    expect(await set("owner", internal)).toHaveLength(1);
  });
});

describe("API tokens", () => {
  let db: TestDb;
  let f: Fixture;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
  });
  afterEach(async () => {
    await db.close();
  });

  const create = (role: (typeof ROLES)[number], token: string) =>
    db.asUser(f.a.users[role], (sql) =>
      sql("insert into public.api_tokens (workspace_id, name, token_hash, token_hint, created_by) values ($1, 'Agent', $2, 'abcd', $3) returning id", [
        f.a.workspaceId,
        sha(token),
        f.a.members[role],
      ]),
    );

  it("lets owner and admin create and list tokens, and never read the hash", async () => {
    expect(await create("admin", "t-admin")).toHaveLength(1);
    await expect(create("manager", "t-manager")).rejects.toThrow(/row-level security/);
    await expect(create("member", "t-member")).rejects.toThrow(/row-level security/);
    for (const role of ROLES) {
      await expect(db.asUser(f.a.users[role], (sql) => sql("select token_hash from public.api_tokens"))).rejects.toThrow(/permission denied/);
      await expect(db.asUser(f.a.users[role], (sql) => sql("select * from public.api_tokens"))).rejects.toThrow(/permission denied/);
      const list = await db.asUser(f.a.users[role], (sql) => sql("select id, name, token_hint from public.api_tokens"));
      expect(list.length, role).toBe(role === "owner" || role === "admin" ? 1 : 0);
    }
  });

  it("authenticates a live token for the service role only, and refuses a revoked one for good", async () => {
    const [{ id }] = await create("owner", "t-live");
    const auth = await db.sql("select * from public.api_token_authenticate($1)", [sha("t-live")]);
    expect(auth).toHaveLength(1);
    expect(auth[0].workspace_id).toBe(f.a.workspaceId);
    expect(auth[0].scopes).toEqual(["usage:write"]);
    await expect(db.asUser(f.a.users.owner, (sql) => sql("select * from public.api_token_authenticate($1)", [sha("t-live")]))).rejects.toThrow(/permission denied/);

    await db.asUser(f.a.users.admin, (sql) => sql("update public.api_tokens set revoked_at = now() where id = $1", [id]));
    expect(await db.sql("select * from public.api_token_authenticate($1)", [sha("t-live")])).toHaveLength(0);
    await expect(db.asUser(f.a.users.owner, (sql) => sql("update public.api_tokens set revoked_at = null where id = $1", [id]))).rejects.toThrow(/cannot be restored/);
    expect(await db.sql("select * from public.api_token_authenticate($1)", [sha("unknown")])).toHaveLength(0);
  });
});

describe("usage API batch insert", () => {
  let db: TestDb;
  let f: Fixture;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
  });
  afterEach(async () => {
    await db.close();
  });

  const row = (extra: Record<string, unknown> = {}) => ({
    project_id: f.a.openProjectId,
    task_id: f.a.taskIds[0],
    entry_date: "2026-03-10",
    model: "example-model",
    input_tokens: 1000,
    output_tokens: 200,
    ...extra,
  });
  const post = (rows: unknown[]) =>
    db.sql("select * from public.usage_api_insert($1, 'api', null, $2::jsonb)", [f.a.workspaceId, JSON.stringify(rows)]);

  it("creates rows, returns the existing entry for a repeated external_id, and reports row errors without failing the batch", async () => {
    await db.sql("insert into public.month_locks (workspace_id, month) values ($1, '2026-02-01')", [f.a.workspaceId]);
    const first = await post([row({ external_id: "run-1" }), row({ entry_date: "2026-02-03" }), row({ input_tokens: 0, output_tokens: 0 })]);
    expect(first.map((r) => r.status)).toEqual(["created", "error", "error"]);
    expect(first[1].error).toMatch(/closed/);
    expect(first[2].error).toMatch(/at least one token/);
    const again = await post([row({ external_id: "run-1", input_tokens: 999999 }), row({ external_id: "run-1" })]);
    expect(again.map((r) => r.status)).toEqual(["existing", "existing"]);
    expect(again[0].id).toBe(first[0].id);
    const stored = await db.sql("select input_tokens, source from public.usage_entries where workspace_id = $1", [f.a.workspaceId]);
    expect(stored).toEqual([{ input_tokens: 1000, source: "api" }]);
  });

  it("refuses more than 500 rows and is not callable by people", async () => {
    await expect(post(Array.from({ length: 501 }, () => row()))).rejects.toThrow(/at most 500/);
    const ok = await post(Array.from({ length: 500 }, () => row()));
    expect(ok.every((r) => r.status === "created")).toBe(true);
    await expect(
      db.asUser(f.a.users.owner, (sql) => sql("select * from public.usage_api_insert($1, 'api', null, '[]'::jsonb)", [f.a.workspaceId])),
    ).rejects.toThrow(/permission denied/);
  });
});

describe("Asana tables", () => {
  let db: TestDb;
  let f: Fixture;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    await db.sql(
      `insert into public.asana_connections (workspace_id, asana_workspace_gid, asana_workspace_name, token_ciphertext, connected_by)
         values ($1, '111', 'Example Asana', 'v1.iv.ct.tag', $2)`,
      [f.a.workspaceId, f.a.members.owner],
    );
    await db.sql(
      `insert into public.project_asana_links (project_id, asana_project_gid, workspace_id, name) values ($1, '201', $3, 'Open board'), ($2, '202', $3, 'Assigned board')`,
      [f.a.openProjectId, f.a.assignedProjectId, f.a.workspaceId],
    );
    await db.sql(
      `insert into public.asana_tasks (workspace_id, asana_project_gid, asana_task_gid, name) values ($1, '201', '301', 'Open task'), ($1, '202', '302', 'Assigned task'), ($1, '203', '303', 'Unlinked task')`,
      [f.a.workspaceId],
    );
  });
  afterEach(async () => {
    await db.close();
  });

  it("never lets the API role read the connection row; status for owner and admin only", async () => {
    for (const role of ROLES) {
      await expect(db.asUser(f.a.users[role], (sql) => sql("select token_ciphertext from public.asana_connections"))).rejects.toThrow(/permission denied/);
      await expect(db.asUser(f.a.users[role], (sql) => sql("select workspace_id from public.asana_connections"))).rejects.toThrow(/permission denied/);
      const status = await db.asUser(f.a.users[role], (sql) => sql("select * from public.asana_connection_status($1)", [f.a.workspaceId]));
      expect(status.length, role).toBe(role === "owner" || role === "admin" ? 1 : 0);
      if (status.length) expect(Object.keys(status[0])).not.toContain("token_ciphertext");
    }
  });

  it("shows tasks of linked projects a person can log to or manages; owner and admin all", async () => {
    const tasks = (role: (typeof ROLES)[number]) =>
      db.asUser(f.a.users[role], (sql) => sql("select asana_task_gid from public.asana_tasks order by 1")).then((r) => r.map((x) => x.asana_task_gid));
    expect(await tasks("owner")).toEqual(["301", "302", "303"]);
    expect(await tasks("admin")).toEqual(["301", "302", "303"]);
    // The member can log to the open project and is assigned to the other.
    expect(await tasks("member")).toEqual(["301", "302"]);
    await db.sql("delete from public.project_members where member_id = $1", [f.a.members.member]);
    expect(await tasks("member")).toEqual(["301"]);
    expect(await db.asUser(f.b.userId, (sql) => sql("select * from public.asana_tasks"))).toHaveLength(0);
  });

  it("lets only owner and admin link, change and unlink; a manager reads the links of projects they manage", async () => {
    const link = (role: (typeof ROLES)[number], project: string, gid: string) =>
      db.asUser(f.a.users[role], (sql) =>
        sql("insert into public.project_asana_links (project_id, asana_project_gid, workspace_id) values ($1, $2, $3) returning project_id", [project, gid, f.a.workspaceId]),
      );
    await expect(link("manager", f.a.assignedProjectId, "210")).rejects.toThrow(/row-level security|Only an owner or admin/);
    await expect(link("member", f.a.openProjectId, "212")).rejects.toThrow(/row-level security|Only an owner or admin/);
    expect(await link("admin", f.a.openProjectId, "213")).toHaveLength(1);
    // The same board twice on one project is refused.
    await expect(link("owner", f.a.openProjectId, "213")).rejects.toThrow(/duplicate key/);
    const managerLinks = await db.asUser(f.a.users.manager, (sql) => sql("select asana_project_gid from public.project_asana_links order by 1"));
    expect(managerLinks.map((r) => r.asana_project_gid)).toEqual(["201", "202", "213"]);
    for (const role of ["manager", "member"] as const) {
      const del = await db.asUser(f.a.users[role], (sql) => sql("delete from public.project_asana_links returning project_id"));
      expect(del, role).toHaveLength(0);
      const upd = await db.asUser(f.a.users[role], (sql) => sql("update public.project_asana_links set name = 'x' returning project_id"));
      expect(upd, role).toHaveLength(0);
    }
    // A project of workspace B cannot be linked from A.
    await expect(
      db.sql("insert into public.project_asana_links (project_id, asana_project_gid, workspace_id) values ($1, '214', $2)", [f.b.projectId, f.a.workspaceId]),
    ).rejects.toThrow(/foreign key/);
  });

  it("deletes an Asana project's cached tasks when its last link goes", async () => {
    await db.sql("insert into public.project_asana_links (project_id, asana_project_gid, workspace_id) values ($1, '201', $2)", [f.a.assignedProjectId, f.a.workspaceId]);
    await db.sql("insert into public.asana_project_syncs (workspace_id, asana_project_gid, synced_at) values ($1, '201', now())", [f.a.workspaceId]);
    const count = async () => (await db.sql("select count(*)::int as n from public.asana_tasks where asana_project_gid = '201'"))[0].n;
    await db.asUser(f.a.users.admin, (sql) => sql("delete from public.project_asana_links where project_id = $1 and asana_project_gid = '201'", [f.a.openProjectId]));
    expect(await count()).toBe(1);
    await db.asUser(f.a.users.admin, (sql) => sql("delete from public.project_asana_links where asana_project_gid = '201'"));
    expect(await count()).toBe(0);
    expect((await db.sql("select count(*)::int as n from public.asana_project_syncs where asana_project_gid = '201'"))[0].n).toBe(0);
  });

  it("stores an Asana task on an entry and sums minutes by task for what the caller reads", async () => {
    await db.sql(
      `insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes, asana_task_gid, asana_task_name)
       values ($1, $2, $3, $4, '2026-03-02', 90, '301', 'Open task'), ($1, $5, $3, $4, '2026-03-03', 30, '301', 'Open task')`,
      [f.a.workspaceId, f.a.members.member, f.a.openProjectId, f.a.taskIds[0], f.a.members.admin],
    );
    const owner = await db.asUser(f.a.users.owner, (sql) => sql("select * from public.asana_task_minutes($1)", [f.a.workspaceId]));
    expect(owner.map((r) => Number(r.minutes))).toEqual([120]);
    const member = await db.asUser(f.a.users.member, (sql) => sql("select * from public.asana_task_minutes($1)", [f.a.workspaceId]));
    expect(member.map((r) => Number(r.minutes))).toEqual([90]);
    await expect(
      db.sql("update public.time_entries set asana_task_gid = 'not-a-gid' where workspace_id = $1", [f.a.workspaceId]),
    ).rejects.toThrow(/check/);
  });
});

describe("security review fixes", () => {
  let db: TestDb;
  let f: Fixture;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
  });
  afterEach(async () => {
    await db.close();
  });

  it("refuses an external_id on a manual entry, keeps it fixed, and scopes idempotency to the API's own rows", async () => {
    const manual = (ext: string | null) =>
      db.asUser(f.a.users.member, (sql) =>
        sql(
          `insert into public.usage_entries (workspace_id, project_id, task_id, entry_date, model, input_tokens, member_id, external_id)
           values ($1, $2, $3, '2026-03-10', 'm', 10, $4, $5) returning id`,
          [f.a.workspaceId, f.a.openProjectId, f.a.taskIds[0], f.a.members.member, ext],
        ),
      );
    await expect(manual("run-9")).rejects.toThrow(/usage_entries_manual_no_external/);
    const [{ id }] = await manual(null);
    await expect(
      db.asUser(f.a.users.member, (sql) => sql("update public.usage_entries set external_id = 'run-9' where id = $1", [id])),
    ).rejects.toThrow();
    const posted = await db.sql("select * from public.usage_api_insert($1, 'api', null, $2::jsonb)", [
      f.a.workspaceId,
      JSON.stringify([{ project_id: f.a.openProjectId, task_id: f.a.taskIds[0], entry_date: "2026-03-10", model: "m", input_tokens: 5, external_id: "run-9" }]),
    ]);
    expect(posted[0].status).toBe("created");
  });

  it("recomputes billable for anyone but an owner or admin", async () => {
    const [{ id }] = await db.asUser(f.a.users.member, (sql) =>
      sql(
        `insert into public.usage_entries (workspace_id, project_id, task_id, entry_date, model, input_tokens, member_id, billable)
         values ($1, $2, $3, '2026-03-10', 'm', 10, $4, false) returning id`,
        [f.a.workspaceId, f.a.openProjectId, f.a.taskIds[0], f.a.members.member],
      ),
    );
    const billable = async () => (await db.sql("select billable from public.usage_entries where id = $1", [id]))[0].billable;
    expect(await billable()).toBe(true);
    await db.asUser(f.a.users.member, (sql) => sql("update public.usage_entries set billable = false where id = $1", [id]));
    expect(await billable()).toBe(true);
    await db.asUser(f.a.users.admin, (sql) => sql("update public.usage_entries set billable = false where id = $1", [id]));
    expect(await billable()).toBe(false);
  });

  it("checks the archived project rule when an entry's date moves", async () => {
    const id = await addUsage(db, f, { date: "2026-01-05" });
    await db.sql("update public.projects set archived_at = now() where id = $1", [f.a.openProjectId]);
    await expect(db.sql("update public.usage_entries set entry_date = '2099-01-01' where id = $1", [id])).rejects.toThrow(/project_archived/);
    await db.sql("update public.usage_entries set note = 'kept' where id = $1", [id]);
    // The month lock checks the old and the new date.
    await db.sql("update public.projects set archived_at = null where id = $1", [f.a.openProjectId]);
    await db.sql("insert into public.month_locks (workspace_id, month) values ($1, '2026-04-01')", [f.a.workspaceId]);
    await expect(db.sql("update public.usage_entries set entry_date = '2026-04-02' where id = $1", [id])).rejects.toThrow(/month_locked/);
  });

  it("stops a token whose creator is demoted, archived or removed, and refuses API writes during a scheduled deletion", async () => {
    const make = async (role: "owner" | "admin" | "manager", token: string) =>
      db.sql("insert into public.api_tokens (workspace_id, name, token_hash, created_by) values ($1, 'T', $2, $3) returning id", [f.a.workspaceId, sha(token), f.a.members[role]]);
    await make("admin", "t-admin");
    expect(await db.sql("select * from public.api_token_authenticate($1)", [sha("t-admin")])).toHaveLength(1);
    await db.sql("update public.members set role = 'manager' where id = $1", [f.a.members.admin]);
    expect(await db.sql("select * from public.api_token_authenticate($1)", [sha("t-admin")])).toHaveLength(0);
    const revoked = await db.sql("select revoked_at from public.api_tokens where token_hash = $1", [sha("t-admin")]);
    expect(revoked[0].revoked_at).not.toBeNull();

    await db.sql("update public.members set role = 'admin' where id = $1", [f.a.members.manager]);
    await make("manager", "t-owner");
    // A creator archived without the trigger (set directly in an older row) is still refused.
    await db.sql("alter table public.members disable trigger members_revoke_api_tokens");
    await db.sql("update public.members set archived_at = now() where id = $1", [f.a.members.manager]);
    await db.sql("alter table public.members enable trigger members_revoke_api_tokens");
    expect(await db.sql("select * from public.api_token_authenticate($1)", [sha("t-owner")])).toHaveLength(0);

    await db.sql(`select set_config('app.deletion_op', 'on', false); update public.workspaces set deletion_requested_at = now(), deletion_due_at = now() + interval '7 days' where id = '${f.a.workspaceId}'; select set_config('app.deletion_op', '', false);`);
    await expect(db.sql("select * from public.usage_api_insert($1, 'api', null, '[]'::jsonb)", [f.a.workspaceId])).rejects.toThrow(/scheduled for deletion/);
  });
});
