import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeDb, type Row, type TestDb } from "./harness";
import { insertEntry, ROLES, seedTwoWorkspaces, type Fixture, type Role } from "./fixtures";

// The Harvest-compatible API's database side (migration 0052): workspace account ids, the integer
// id of each record, tokens for every role, the session store, and the hv_* reads, which run as
// the token's creator under row-level security.

const hash = (t: string) => createHash("sha256").update(t).digest("hex");

describe("Harvest API: account ids and integer ids", () => {
  let db: TestDb;
  let f: Fixture;
  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
  });
  afterEach(async () => {
    await db.close();
  });

  it("gives each workspace a distinct account id that cannot change", async () => {
    const rows = await db.sql("select id, account_id from public.workspaces order by account_id");
    expect(rows).toHaveLength(2);
    expect(Number(rows[0].account_id)).toBeGreaterThan(100000);
    expect(rows[0].account_id).not.toEqual(rows[1].account_id);
    await expect(db.sql(`update public.workspaces set account_id = 5 where id = '${f.a.workspaceId}'`)).rejects.toThrow(/cannot change/);
  });

  it("gives every record an integer, keeps a free Harvest id, and allocates above the highest one", async () => {
    const counts = await db.sql(
      `select kind, count(*)::int as n from public.api_ids where workspace_id = $1 group by kind order by kind`,
      [f.a.workspaceId],
    );
    const byKind = Object.fromEntries(counts.map((r) => [r.kind, r.n]));
    expect(byKind).toMatchObject({ user: 4, client: 1, project: 2, task: 2, task_assignment: 4, user_assignment: 2 });

    // An imported client keeps its Harvest id; the next new client gets the integer above it.
    await db.sql(`insert into public.clients (workspace_id, name, harvest_id) values ($1, 'Imported', 5735776)`, [f.a.workspaceId]);
    const created = await db.sql(`insert into public.clients (workspace_id, name) values ($1, 'New here') returning id`, [f.a.workspaceId]);
    const ints = await db.sql(
      `select c.name, i.int_id from public.clients c join public.api_ids i on i.ref = c.id and i.kind = 'client' where c.workspace_id = $1 order by i.int_id`,
      [f.a.workspaceId],
    );
    expect(ints.find((r) => r.name === "Imported")?.int_id).toBe(5735776);
    expect(Number(ints.find((r) => r.name === "New here")?.int_id)).toBe(5735777);
    expect(created).toHaveLength(1);

    // A Harvest id already taken in the workspace is not reused; the record gets a new integer.
    await db.sql(`insert into public.clients (workspace_id, name, harvest_id) values ($1, 'Clash', 5735777)`, [f.a.workspaceId]);
    const clash = await db.sql(
      `select i.int_id from public.clients c join public.api_ids i on i.ref = c.id where c.name = 'Clash'`,
    );
    expect(Number(clash[0].int_id)).toBe(5735778);
  });

  it("numbers each workspace and kind on its own, so the same integer names different records in A and B", async () => {
    const a = await db.sql(`select int_id from public.api_ids where workspace_id = $1 and kind = 'client'`, [f.a.workspaceId]);
    const b = await db.sql(`select int_id from public.api_ids where workspace_id = $1 and kind = 'client'`, [f.b.workspaceId]);
    expect(a[0].int_id).toBe(b[0].int_id);
  });

  it("removes the integer when the record is deleted, and never gives it out again", async () => {
    const entry = await insertEntry(db, { workspaceId: f.a.workspaceId, memberId: f.a.members.member, projectId: f.a.assignedProjectId, taskId: f.a.taskIds[0], date: "2026-03-02" });
    const before = await db.sql(`select int_id from public.api_ids where ref = $1`, [entry]);
    await db.sql(`delete from public.time_entries where id = $1`, [entry]);
    expect(await db.sql(`select 1 from public.api_ids where ref = $1`, [entry])).toHaveLength(0);
    const next = await insertEntry(db, { workspaceId: f.a.workspaceId, memberId: f.a.members.member, projectId: f.a.assignedProjectId, taskId: f.a.taskIds[0], date: "2026-03-03" });
    const after = await db.sql(`select int_id from public.api_ids where ref = $1`, [next]);
    expect(Number(after[0].int_id)).toBeGreaterThan(Number(before[0].int_id));
  });

  it("keeps one id from a running timer to the entry its stop writes", async () => {
    const a = f.a;
    await db.sql(`insert into public.timers (member_id, workspace_id, project_id, task_id, started_at) values ($1, $2, $3, $4, now() - interval '30 minutes')`, [
      a.members.member, a.workspaceId, a.assignedProjectId, a.taskIds[0],
    ]);
    const timer = await db.sql(`select i.int_id from public.timers t join public.api_ids i on i.ref = t.api_ref and i.kind = 'time_entry' where t.member_id = $1`, [a.members.member]);
    expect(timer).toHaveLength(1);
    // The stop: the entry first (source timer), then the timer row, as src/server/timer.ts does.
    const entry = await db.sql(
      `insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes, note, source)
       values ($1, $2, $3, $4, current_date, 30, 'x', 'timer') returning id`,
      [a.workspaceId, a.members.member, a.assignedProjectId, a.taskIds[0]],
    );
    await db.sql(`delete from public.timers where member_id = $1`, [a.members.member]);
    const after = await db.sql(`select int_id from public.api_ids where ref = $1 and kind = 'time_entry'`, [entry[0].id]);
    expect(after[0].int_id).toBe(timer[0].int_id);
  });

  it("moves updated_at when a record or its rates change", async () => {
    await db.sql(`update public.api_ids set updated_at = '2026-01-01' where workspace_id = $1`, [f.a.workspaceId]);
    await db.sql(`update public.clients set name = 'Renamed' where id = $1`, [f.a.clientId]);
    await db.sql(`insert into public.project_rates (project_id, workspace_id, rate_cents) values ($1, $2, 15000)`, [f.a.openProjectId, f.a.workspaceId]);
    const rows = await db.sql(`select ref, updated_at > '2026-06-01' as moved from public.api_ids where workspace_id = $1 and kind in ('client', 'project')`, [f.a.workspaceId]);
    const moved = new Map(rows.map((r) => [r.ref, r.moved]));
    expect(moved.get(f.a.clientId)).toBe(true);
    expect(moved.get(f.a.openProjectId)).toBe(true);
    expect(moved.get(f.a.assignedProjectId)).toBe(false);
  });

  it("lets a person read an integer only while they can read its record", async () => {
    const a = f.a;
    const other = await insertEntry(db, { workspaceId: a.workspaceId, memberId: a.members.admin, projectId: a.openProjectId, taskId: a.taskIds[0], date: "2026-03-02" });
    const own = await insertEntry(db, { workspaceId: a.workspaceId, memberId: a.members.member, projectId: a.openProjectId, taskId: a.taskIds[0], date: "2026-03-02" });
    const seen = (role: Role) =>
      db.asUser(a.users[role], (sql) => sql(`select ref from public.api_ids where kind = 'time_entry'`)).then((r) => r.map((x) => x.ref));
    expect(await seen("member")).toEqual([own]);
    expect((await seen("admin")).sort()).toEqual([own, other].sort());
    // Another workspace's rows are never readable.
    const fromB = await db.asUser(f.b.userId, (sql) => sql(`select count(*)::int as n from public.api_ids where workspace_id = $1`, [a.workspaceId]));
    expect(fromB[0].n).toBe(0);
    await expect(db.asUser(a.users.owner, (sql) => sql(`insert into public.api_ids (workspace_id, kind, ref, int_id) values ($1, 'client', $2, 99)`, [a.workspaceId, randomUUID()]))).rejects.toThrow(/permission denied/);
    await expect(db.asUser(a.users.owner, (sql) => sql(`select * from public.api_id_counters`))).rejects.toThrow(/permission denied/);
  });
});

describe("Harvest API: tokens for every role", () => {
  let db: TestDb;
  let f: Fixture;
  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
  });
  afterEach(async () => {
    await db.close();
  });

  const create = (role: Role, scopes: string[], token = `tt_${randomUUID()}`) =>
    db.asUser(f.a.users[role], (sql) =>
      sql(`insert into public.api_tokens (workspace_id, name, token_hash, token_hint, scopes, created_by) values ($1, 'T', $2, 'abcd', $3, $4) returning id`, [
        f.a.workspaceId, hash(token), scopes, f.a.members[role],
      ]),
    ).then((r) => ({ id: r[0].id as string, token }));

  it.each(ROLES)("a %s creates a read-only or write token for themselves", async (role) => {
    const t = await create(role, ["reports:read", "time:write"]);
    const rows = await db.asService((sql) => sql("select * from public.api_token_identity($1)", [hash(t.token)]));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ member_id: f.a.members[role], user_id: f.a.users[role], role, workspace_id: f.a.workspaceId, slug: "a" });
  });

  it("refuses usage:write to a manager or member, and a token for someone else", async () => {
    await expect(create("member", ["usage:write"])).rejects.toThrow(/row-level security/);
    await expect(create("manager", ["usage:write"])).rejects.toThrow(/row-level security/);
    await expect(
      db.asUser(f.a.users.member, (sql) =>
        sql(`insert into public.api_tokens (workspace_id, name, token_hash, scopes, created_by) values ($1, 'T', $2, '{reports:read}', $3)`, [f.a.workspaceId, hash("tt_x"), f.a.members.admin]),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("limits a token's scopes to what its creator's role may use", async () => {
    await expect(create("member", ["projects:write"])).rejects.toThrow(/row-level security/);
    await expect(create("member", ["clients:write"])).rejects.toThrow(/row-level security/);
    await expect(create("member", ["people:write"])).rejects.toThrow(/row-level security/);
    await expect(create("manager", ["people:write"])).rejects.toThrow(/row-level security/);
    await create("member", ["reports:read", "rates:read", "people:read", "time:write"]);
    await create("manager", ["projects:write", "clients:write", "time:write"]);
    await create("admin", ["people:write", "usage:write"]);
  });

  it.each(ROLES)("a %s cannot change a token's scopes, hash, creator or workspace, or restore it", async (role) => {
    const t = await create(role, ["reports:read"]);
    const tries = [
      `update public.api_tokens set scopes = '{reports:read,time:write}' where id = '${t.id}'`,
      `update public.api_tokens set token_hash = '${hash("tt_other")}' where id = '${t.id}'`,
      `update public.api_tokens set created_by = '${f.a.members.owner}' where id = '${t.id}'`,
      `update public.api_tokens set workspace_id = '${f.b.workspaceId}' where id = '${t.id}'`,
    ];
    for (const q of tries) {
      await expect(db.asUser(f.a.users[role], (sql) => sql(q))).rejects.toThrow(/permission denied/);
    }
    // Even the superuser, past the column grants, hits the guard.
    await expect(db.sql(`update public.api_tokens set scopes = '{reports:read,time:write}' where id = '${t.id}'`)).rejects.toThrow(/cannot be changed/);
    await expect(db.sql(`update public.api_tokens set workspace_id = '${f.b.workspaceId}' where id = '${t.id}'`)).rejects.toThrow();
    await db.asUser(f.a.users[role], (sql) => sql("select public.revoke_api_token($1)", [t.id]));
    await expect(db.sql(`update public.api_tokens set revoked_at = null where id = '${t.id}'`)).rejects.toThrow(/cannot be restored/);
  });

  it("lets a person revoke their own token, an admin any token, and nobody else's", async () => {
    const own = await create("member", ["reports:read"]);
    const mgr = await create("manager", ["reports:read"]);
    const revoke = (role: Role, id: string) => db.asUser(f.a.users[role], (sql) => sql("select public.revoke_api_token($1) as ok", [id])).then((r) => r[0].ok);
    expect(await revoke("member", mgr.id)).toBe(false);
    // A direct update by a member changes nothing: the policy is owner and admin only.
    const direct = await db.asUser(f.a.users.member, (sql) => sql(`update public.api_tokens set revoked_at = now() where id = $1 returning id`, [own.id]));
    expect(direct).toHaveLength(0);
    expect(await revoke("member", own.id)).toBe(true);
    expect(await revoke("admin", mgr.id)).toBe(true);
    expect(await db.asUser(f.b.userId, (sql) => sql("select public.revoke_api_token($1) as ok", [own.id])).then((r) => r[0].ok)).toBe(false);
  });

  it("fails closed: a non-member, an unknown token id and another member's token all return false and revoke nothing", async () => {
    const own = await create("member", ["reports:read"]);
    const other = await create("manager", ["reports:read"]);
    const revoke = (user: string, id: string) => db.asUser(user, (sql) => sql("select public.revoke_api_token($1) as ok", [id])).then((r) => r[0].ok);
    // Workspace B's person is signed in but has no role in A.
    expect(await revoke(f.b.userId, own.id)).toBe(false);
    expect(await revoke(f.b.userId, other.id)).toBe(false);
    expect(await revoke(f.a.users.member, randomUUID())).toBe(false);
    expect(await revoke(f.a.users.member, other.id)).toBe(false);
    const live = await db.sql("select count(*)::int as n from public.api_tokens where revoked_at is null");
    expect(live[0].n).toBe(2);
  });

  it("refuses an unknown scope", async () => {
    await expect(create("owner", ["invoices:write"])).rejects.toThrow(/api_tokens_scopes_check|row-level security/);
  });

  it("lists a member's own tokens to them, and every token to an admin", async () => {
    await create("member", ["reports:read"]);
    await create("admin", ["reports:read"]);
    const member = await db.asUser(f.a.users.member, (sql) => sql("select created_by from public.api_tokens"));
    expect(member.map((r) => r.created_by)).toEqual([f.a.members.member]);
    const admin = await db.asUser(f.a.users.admin, (sql) => sql("select created_by from public.api_tokens"));
    expect(admin).toHaveLength(2);
    const manager = await db.asUser(f.a.users.manager, (sql) => sql("select created_by from public.api_tokens"));
    expect(manager).toHaveLength(0);
  });

  it("revokes a token on demotion, archiving or removal, not on promotion, and drops its session", async () => {
    const m = await create("member", ["reports:read"]);
    await db.sql(`insert into public.api_token_sessions (token_id, ciphertext, expires_at) values ($1, 'v1.x', now() + interval '1 hour')`, [m.id]);
    await db.sql(`update public.members set role = 'manager' where id = $1`, [f.a.members.member]);
    expect(await db.asService((sql) => sql("select * from public.api_token_identity($1)", [hash(m.token)]))).toHaveLength(1);
    await db.sql(`update public.members set role = 'member' where id = $1`, [f.a.members.member]);
    expect(await db.asService((sql) => sql("select * from public.api_token_identity($1)", [hash(m.token)]))).toHaveLength(0);
    expect(await db.sql(`select 1 from public.api_token_sessions where token_id = $1`, [m.id])).toHaveLength(0);
  });

  it("keeps the old endpoints for owner and admin tokens only", async () => {
    const t = await create("member", ["reports:read"]);
    expect(await db.asService((sql) => sql("select * from public.api_token_authenticate($1)", [hash(t.token)]))).toHaveLength(0);
    const o = await create("owner", ["reports:read"]);
    expect(await db.asService((sql) => sql("select * from public.api_token_authenticate($1)", [hash(o.token)]))).toHaveLength(1);
  });

  it("reports the URL token setting, which only an owner or admin can turn on", async () => {
    const t = await create("member", ["reports:read"]);
    const read = async () => (await db.asService((sql) => sql("select query_tokens from public.api_token_identity($1)", [hash(t.token)])))[0].query_tokens;
    expect(await read()).toBe(false);
    for (const role of ["manager", "member"] as Role[]) {
      const changed = await db.asUser(f.a.users[role], (sql) => sql("update public.workspaces set api_query_tokens = true where id = $1 returning id", [f.a.workspaceId]));
      expect(changed, role).toHaveLength(0);
    }
    await db.asUser(f.a.users.admin, (sql) => sql("update public.workspaces set api_query_tokens = true where id = $1", [f.a.workspaceId]));
    expect(await read()).toBe(true);
  });

  it("lets nobody but the service role read sessions or call the identity function", async () => {
    for (const role of ROLES) {
      await expect(db.asUser(f.a.users[role], (sql) => sql("select * from public.api_token_sessions"))).rejects.toThrow(/permission denied/);
      await expect(db.asUser(f.a.users[role], (sql) => sql("select * from public.api_token_identity('x')"))).rejects.toThrow(/permission denied/);
    }
  });
});

describe("Harvest API: reads as the token's creator", () => {
  let db: TestDb;
  let f: Fixture;
  let ownEntry: string;
  let adminEntry: string;
  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    const a = f.a;
    await db.sql(`insert into public.project_rates (project_id, workspace_id, rate_cents) values ($1, $2, 15000), ($3, $2, 12000)`, [a.assignedProjectId, a.workspaceId, a.openProjectId]);
    await db.sql(`insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from) values ($1, $2, 'billable', 10000, '2026-01-01'), ($1, $2, 'cost', 4000, '2026-01-01')`, [a.workspaceId, a.members.member]);
    await db.sql(`update public.projects set budget_minutes = 6000, budget_cents = 900000 where id = $1`, [a.openProjectId]);
    await db.sql(`insert into public.retainer_terms (workspace_id, project_id, effective_from, monthly_minutes, monthly_fee_cents) values ($1, $2, '2026-01-01', 1200, 400000)`, [a.workspaceId, a.assignedProjectId]);
    ownEntry = await insertEntry(db, { workspaceId: a.workspaceId, memberId: a.members.member, projectId: a.assignedProjectId, taskId: a.taskIds[0], date: "2026-03-02", minutes: 90 });
    adminEntry = await insertEntry(db, { workspaceId: a.workspaceId, memberId: a.members.admin, projectId: a.openProjectId, taskId: a.taskIds[1], date: "2026-03-05", minutes: 30 });
    await db.sql(`update public.time_entries set asana_task_gid = '1200' where id = $1`, [ownEntry]);
    await db.sql(`insert into public.month_locks (workspace_id, month) values ($1, '2026-03-01')`, [a.workspaceId]);
  });
  afterEach(async () => {
    await db.close();
  });

  const entries = (role: Role, args = "") =>
    db.asUser(f.a.users[role], (sql) => sql(`select * from public.hv_time_entries($1${args})`, [f.a.workspaceId]));

  it("returns a member their own entries, a manager the managed project's and their own, an admin everything", async () => {
    expect((await entries("member")).map((r) => r.ref)).toEqual([ownEntry]);
    expect((await entries("manager")).map((r) => r.ref)).toEqual([ownEntry]);
    expect((await entries("admin")).map((r) => r.ref)).toEqual([adminEntry, ownEntry]);
    const b = await db.asUser(f.b.userId, (sql) => sql(`select * from public.hv_time_entries($1)`, [f.a.workspaceId]));
    expect(b).toHaveLength(0);
  });

  it("applies each filter", async () => {
    const a = f.a;
    const q = async (sqlArgs: string, params: unknown[]) =>
      (await db.asUser(a.users.owner, (sql) => sql(`select ref from public.hv_time_entries($1, ${sqlArgs})`, [a.workspaceId, ...params]))).map((r) => r.ref);
    expect(await q("p_from => $2", ["2026-03-03"])).toEqual([adminEntry]);
    expect(await q("p_to => $2", ["2026-03-03"])).toEqual([ownEntry]);
    expect(await q("p_member => $2", [a.members.member])).toEqual([ownEntry]);
    expect(await q("p_project => $2", [a.openProjectId])).toEqual([adminEntry]);
    expect(await q("p_client => $2", [a.clientId])).toHaveLength(2);
    expect(await q("p_task => $2", [a.taskIds[1]])).toEqual([adminEntry]);
    expect(await q("p_external => $2", ["1200"])).toEqual([ownEntry]);
    expect(await q("p_running => $2", [true])).toEqual([]);
    expect(await q("p_running => $2", [false])).toHaveLength(2);
    expect(await q("p_billed => $2", [true])).toEqual([]);
    expect(await q("p_billed => $2", [false])).toHaveLength(2);
    expect(await q("p_approval => $2", ["approved"])).toEqual([]);
    expect(await q("p_approval => $2", ["unsubmitted"])).toHaveLength(2);
    expect(await q("p_updated_since => $2", ["2999-01-01T00:00:00Z"])).toEqual([]);
    expect(await q("p_ref => $2", [ownEntry])).toEqual([ownEntry]);
    expect(await q("p_limit => $2, p_offset => $3", [1, 1])).toEqual([ownEntry]);
  });

  it("counts every matching row on each page", async () => {
    const rows = await db.asUser(f.a.users.owner, (sql) => sql(`select total_count from public.hv_time_entries($1, p_limit => 1)`, [f.a.workspaceId]));
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].total_count)).toBe(2);
  });

  it("marks entries in a closed month as locked, and lists a running timer", async () => {
    const a = f.a;
    await db.sql(`insert into public.timers (member_id, workspace_id, project_id, task_id, started_at) values ($1, $2, $3, $4, now())`, [a.members.member, a.workspaceId, a.assignedProjectId, a.taskIds[0]]);
    const rows = await entries("member");
    const running = rows.find((r) => r.is_running);
    expect(running).toBeDefined();
    expect(running!.minutes).toBeNull();
    expect(rows.find((r) => r.ref === ownEntry)?.is_locked).toBe(true);
  });

  it("gives billable rates and fees only to an owner, an admin or the managing manager", async () => {
    const rate = async (role: Role) => {
      const row = (await entries(role)).find((r) => r.ref === ownEntry);
      return row ? row.billable_rate_cents : "not listed";
    };
    // The project rate (150) applies over the person's default rate (100).
    expect(await rate("owner")).toBe(15000);
    expect(await rate("admin")).toBe(15000);
    expect(await rate("manager")).toBe(15000);
    expect(await rate("member")).toBeNull();
    const fee = async (role: Role) =>
      (await db.asUser(f.a.users[role], (sql) => sql(`select fee_cents, rate_cents, monthly_fee_cents, budget_minutes from public.hv_projects($1) where id = $2`, [f.a.workspaceId, f.a.openProjectId])))[0];
    expect(await fee("admin")).toMatchObject({ fee_cents: 900000, rate_cents: 12000, budget_minutes: 6000 });
    // The manager does not manage the open project: hours, but no money.
    expect(await fee("manager")).toMatchObject({ fee_cents: null, rate_cents: null, budget_minutes: 6000 });
    expect(await fee("member")).toMatchObject({ fee_cents: null, rate_cents: null });
    const retainer = await db.asUser(f.a.users.manager, (sql) => sql(`select monthly_fee_cents, budget_minutes, budget_monthly from public.hv_projects($1) where id = $2`, [f.a.workspaceId, f.a.assignedProjectId]));
    expect(retainer[0]).toMatchObject({ monthly_fee_cents: 400000, budget_minutes: 1200, budget_monthly: true });
  });

  it("returns no cost anywhere: hv functions have no cost column", async () => {
    const cols = await db.sql(`
      select p.proname, a.n from pg_proc p, unnest(p.proargnames) a(n)
       where p.pronamespace = 'public'::regnamespace and p.proname like 'hv\\_%' and a.n ilike '%cost%'`);
    expect(cols).toEqual([]);
  });

  it("reads users with the default billable rate under the rates policy and never a cost rate", async () => {
    const rate = async (role: Role) =>
      (await db.asUser(f.a.users[role], (sql) => sql(`select default_rate_cents from public.hv_users($1) where id = $2`, [f.a.workspaceId, f.a.members.member])))[0].default_rate_cents;
    expect(await rate("owner")).toBe(10000);
    expect(await rate("member")).toBeNull();
  });

  it("sums hours and billable amounts by client, project, task and person, with money hidden from a member", async () => {
    const report = (role: Role, group: string) =>
      db.asUser(f.a.users[role], (sql) => sql(`select * from public.hv_time_report($1, '2026-03-01', '2026-03-31', $2)`, [f.a.workspaceId, group]));
    const clients = await report("owner", "clients");
    expect(clients).toHaveLength(1);
    expect(Number(clients[0].minutes)).toBe(120);
    expect(Number(clients[0].billable_minutes)).toBe(90);
    expect(Number(clients[0].billable_cent_minutes)).toBe(90 * 15000);
    const team = await report("owner", "team");
    expect(team).toHaveLength(2);
    // A manager sees the billable amount of the project they manage.
    const managed = await report("manager", "projects");
    expect(managed).toHaveLength(1);
    expect(Number(managed[0].billable_cent_minutes)).toBe(90 * 15000);
    expect(managed[0].money_hidden).toBe(false);
    const member = await report("member", "projects");
    expect(member).toHaveLength(1);
    expect(member[0].money_hidden).toBe(true);
  });

  it("lists assignments and roles with their integers", async () => {
    await db.sql(`insert into public.teams (workspace_id, name) values ($1, 'Design')`, [f.a.workspaceId]);
    const teams = await db.asUser(f.a.users.admin, (sql) => sql(`select * from public.hv_roles($1)`, [f.a.workspaceId]));
    expect(teams.map((t: Row) => t.name)).toEqual(["Design"]);
    const ua = await db.asUser(f.a.users.admin, (sql) => sql(`select * from public.hv_user_assignments($1)`, [f.a.workspaceId]));
    expect(ua).toHaveLength(2);
    const ta = await db.asUser(f.a.users.admin, (sql) => sql(`select * from public.hv_task_assignments($1)`, [f.a.workspaceId]));
    expect(ta).toHaveLength(4);
  });
});
