// The read API (migration 0047, src/server/api/read.ts): scopes, which fields each scope adds,
// isolation between workspaces, revoked and orphaned tokens, parameter checks, the rate limit,
// and a walk over the keys of every answer that no cost, margin or rate field appears in.
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRateLimiter } from "@/server/assistant/rate-limit";
import { readApi, type ReadDeps, type TokenRow } from "@/server/api/read";
import { makeDb, type TestDb } from "./harness";
import { insertEntry, seedTwoWorkspaces, type Fixture } from "./fixtures";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const tok = (name: string) => `tt_${name.padEnd(24, "x")}`;

let db: TestDb;
let f: Fixture;
let bOwner: string;

function deps(limit = 10_000): ReadDeps {
  return {
    authenticate: async (hash) =>
      ((await db.asService((sql) => sql("select * from public.api_token_authenticate($1)", [hash])))[0] as TokenRow | undefined) ?? null,
    rpc: async <T,>(fn: string, args: Record<string, unknown>) => {
      if (!/^api_[a-z_]+$/.test(fn)) throw new Error(`not an api function: ${fn}`);
      const names = Object.keys(args);
      const call = `select * from public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(", ")})`;
      const rows = await db.asService((sql) => sql(call, names.map((n) => args[n])));
      // PostgREST sends dates as YYYY-MM-DD strings; PGlite gives Date objects at UTC midnight.
      return rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Date ? v.toISOString().slice(0, 10) : v]))) as T[];
    },
    timezone: async (ws) => String((await db.sql("select timezone from public.workspaces where id = $1", [ws]))[0].timezone),
    limiter: createRateLimiter(limit, 60_000),
    today: () => "2026-03-15",
  };
}

async function get(slug: string, path: string, token: string | null, d: ReadDeps = deps()) {
  const [resource, query = ""] = path.split("?");
  return readApi(slug, resource, token ? `Bearer ${token}` : null, new URLSearchParams(query), d);
}

async function addToken(ws: string, creator: string, name: string, scopes: string[]): Promise<string> {
  await db.sql("insert into public.api_tokens (workspace_id, name, token_hash, scopes, created_by) values ($1, $2, $3, $4, $5)", [ws, name, sha(tok(name)), scopes, creator]);
  return tok(name);
}

/** Every key in a JSON value, at any depth. */
function keysOf(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) for (const v of value) keysOf(v, out);
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      keysOf(v, out);
    }
  }
  return out;
}

const READS = [
  "time-entries?from=2026-01-01&to=2026-03-31",
  "hours?from=2026-01-01&to=2026-03-31&group=client&then=person",
  "hours?from=2026-01-01&to=2026-03-31&group=person",
  "hours?from=2026-01-01&to=2026-03-31&group=task&then=project",
  "retainers?month=2026-03",
  "projects-budget",
  "clients",
  "projects",
  "people",
];

const NEVER = /cost|margin|calendar|assistant|token|usage|hash/i;
const MONEY = /rate|amount|fee|cents/i;

let T: { usage: string; reports: string; rates: string; people: string; b: string };

beforeAll(async () => {
  db = await makeDb();
  f = await seedTwoWorkspaces(db);
  const a = f.a;
  bOwner = randomUUID();
  const bUser = randomUUID();
  await db.sql(`
    insert into auth.users (id, email) values ('${bUser}', 'owner@b.example.com');
    insert into public.members (id, workspace_id, user_id, email, name, role) values ('${bOwner}', '${f.b.workspaceId}', '${bUser}', 'owner@b.example.com', 'B owner', 'owner');
    insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from) values
      ('${a.workspaceId}', '${a.members.member}', 'billable', 12000, '2026-01-01'),
      ('${a.workspaceId}', '${a.members.member}', 'cost', 7000, '2026-01-01'),
      ('${a.workspaceId}', '${a.members.manager}', 'billable', 15000, '2026-01-01'),
      ('${a.workspaceId}', '${a.members.manager}', 'cost', 9000, '2026-01-01');
    insert into public.retainer_terms (workspace_id, project_id, effective_from, monthly_minutes, monthly_fee_cents)
      values ('${a.workspaceId}', '${a.assignedProjectId}', '2026-01-01', 600, 300000);
    update public.members set name = '' where id = '${a.members.admin}';
    update public.projects set budget_minutes = 120, budget_cents = 50000, starts_on = '2026-03-02', ends_on = '2026-03-31' where id = '${a.openProjectId}';
    insert into public.workspace_holidays (workspace_id, holiday_on, name) values ('${a.workspaceId}', '2026-03-16', 'Example holiday');
  `);
  const [billable, admin] = a.taskIds;
  const e1 = await insertEntry(db, { workspaceId: a.workspaceId, memberId: a.members.member, projectId: a.openProjectId, taskId: billable, date: "2026-03-03", minutes: 90 });
  await insertEntry(db, { workspaceId: a.workspaceId, memberId: a.members.manager, projectId: a.assignedProjectId, taskId: admin, date: "2026-03-04", minutes: 45 });
  await insertEntry(db, { workspaceId: a.workspaceId, memberId: a.members.member, projectId: a.assignedProjectId, taskId: billable, date: "2026-02-10", minutes: 120 });
  await insertEntry(db, { workspaceId: a.workspaceId, memberId: a.members.admin, projectId: a.openProjectId, taskId: billable, date: "2026-03-05", minutes: 20 });
  await db.sql("update public.time_entries set asana_task_gid = '123', asana_task_name = 'Example task' where id = $1", [e1]);
  T = {
    usage: await addToken(a.workspaceId, a.members.owner, "usage", ["usage:write"]),
    reports: await addToken(a.workspaceId, a.members.owner, "reports", ["reports:read"]),
    rates: await addToken(a.workspaceId, a.members.admin, "rates", ["reports:read", "rates:read"]),
    people: await addToken(a.workspaceId, a.members.owner, "people", ["reports:read", "rates:read", "people:read"]),
    b: await addToken(f.b.workspaceId, bOwner, "b", ["reports:read", "rates:read", "people:read"]),
  };
});
afterAll(async () => {
  await db.close();
});

describe("read API scopes", () => {
  it("refuses a usage:write token on every read", async () => {
    for (const path of READS) {
      const r = await get("a", path, T.usage);
      expect(r.status, path).toBe(403);
    }
  });

  it("gives reports:read no money fields and no emails", async () => {
    for (const path of READS) {
      const r = await get("a", path, T.reports);
      expect(r.status, path).toBe(200);
      const keys = keysOf(r.body);
      expect(keys.filter((k) => MONEY.test(k)), path).toEqual([]);
      expect(keys, path).not.toContain("email");
    }
    const people = (await get("a", "people", T.reports)).body as { data: { name: string }[] };
    // The admin has no name: without people:read the email is not shown in its place.
    expect(people.data.map((p) => p.name)).toContain("Unnamed person");
    expect(JSON.stringify(people)).not.toMatch(/@/);
  });

  it("adds billable rates, amounts and fees with rates:read, and nothing about cost", async () => {
    const entries = (await get("a", "time-entries?from=2026-03-01&to=2026-03-31", T.rates)).body as { data: Record<string, unknown>[] };
    const first = entries.data.find((e) => e.minutes === 90)!;
    expect(first.billable_rate_cents).toBe(12000);
    expect(first.billable_amount_cents).toBe(18000);
    const ret = (await get("a", "retainers?month=2026-03", T.rates)).body as { data: Record<string, unknown>[] };
    expect(ret.data[0]).toMatchObject({ fee_cents: 300000, fee_source: "standing", allotted_hours: 10 });
    const hours = (await get("a", "hours?from=2026-03-01&to=2026-03-31&group=client", T.rates)).body as { data: Record<string, unknown>[] };
    expect(hours.data[0].billable_amount_cents).toBeGreaterThan(0);
    expect(JSON.stringify(entries)).not.toMatch(/7000|9000/);
  });

  it("adds emails with people:read", async () => {
    const people = (await get("a", "people", T.people)).body as { data: Record<string, unknown>[] };
    expect(people.data.every((p) => typeof p.email === "string")).toBe(true);
    expect(people.data.map((p) => p.name)).toContain("admin@a.example.com");
  });

  it("never has a cost, margin, calendar, assistant or token field in any answer for any scope", async () => {
    for (const token of [T.reports, T.rates, T.people]) {
      for (const path of [...READS, "time-entries?from=2026-01-01&to=2026-03-31&per_page=1&page=2"]) {
        const r = await get("a", path, token);
        expect(r.status, path).toBe(200);
        expect(keysOf(r.body).filter((k) => NEVER.test(k)), path).toEqual([]);
      }
    }
  });
});

describe("read API data", () => {
  it("returns entries with hours, Asana task, task group and source, newest first, paged", async () => {
    const r = await get("a", "time-entries?from=2026-01-01&to=2026-03-31&per_page=2", T.reports);
    const body = r.body as { data: Record<string, unknown>[]; page: number; next_page: number | null; total: number };
    expect(body.total).toBe(4);
    expect(body.next_page).toBe(2);
    expect(body.data.map((e) => e.date)).toEqual(["2026-03-05", "2026-03-04"]);
    const p2 = (await get("a", "time-entries?from=2026-01-01&to=2026-03-31&per_page=2&page=2", T.reports)).body as { data: Record<string, unknown>[]; next_page: number | null };
    expect(p2.next_page).toBeNull();
    const e1 = p2.data.find((e) => e.minutes === 90)!;
    expect(e1).toMatchObject({ hours: 1.5, client: "A client", project: "A open", task: "Strategy", person: "A member", billable: true, asana_task: "Example task", source: "manual" });
    expect(e1).toHaveProperty("task_group");
    const past = (await get("a", "time-entries?from=2026-01-01&to=2026-03-31&page=9", T.reports)).body as { data: unknown[]; total: number; next_page: number | null };
    expect(past).toMatchObject({ data: [], total: 4, next_page: null });
  });

  it("filters by client, project and person name or id, and billable", async () => {
    const byName = (await get("a", "time-entries?from=2026-01-01&to=2026-03-31&person=a%20member", T.reports)).body as { total: number };
    expect(byName.total).toBe(2);
    const byProject = (await get("a", `time-entries?from=2026-01-01&to=2026-03-31&project=${f.a.assignedProjectId}`, T.reports)).body as { total: number };
    expect(byProject.total).toBe(2);
    const billable = (await get("a", "time-entries?from=2026-01-01&to=2026-03-31&billable=false", T.reports)).body as { total: number };
    expect(billable.total).toBe(1);
    // An email names a person only with people:read.
    expect((await get("a", "time-entries?from=2026-01-01&to=2026-03-31&person=member@a.example.com", T.reports)).status).toBe(400);
    expect(((await get("a", "time-entries?from=2026-01-01&to=2026-03-31&person=member@a.example.com", T.people)).body as { total: number }).total).toBe(2);
  });

  it("groups hours and totals them like the entries", async () => {
    const r = (await get("a", "hours?from=2026-01-01&to=2026-03-31&group=person&then=client", T.reports)).body as {
      data: Record<string, unknown>[];
      totals: { minutes: number; hours: number; entries: number; billable_minutes: number };
    };
    expect(r.totals).toMatchObject({ minutes: 275, hours: 4.58, entries: 4, billable_minutes: 230 });
    const member = r.data.find((g) => g.person === "A member")!;
    expect(member).toMatchObject({ client: "A client", minutes: 210, hours: 3.5, entries: 2 });
    expect(r.data.map((g) => g.person)).toContain("Unnamed person");
  });

  it("reports retainers with allotment, use, projection and status", async () => {
    const r = (await get("a", "retainers?month=2026-03", T.reports)).body as { data: Record<string, unknown>[] };
    expect(r.data).toHaveLength(1);
    // February used 120 of 600 minutes; no rollover, so March has 10 hours.
    expect(r.data[0]).toMatchObject({ project: "A assigned", month: "2026-03", allotted_hours: 10, hours_used: 0.75, status: expect.any(String) });
    expect(r.data[0].projected_hours).not.toBeNull();
  });
});

describe("read API projects-budget", () => {
  it("reports each active fixed-fee and hourly project's hours against its budget, status and schedule, without fees for reports:read", async () => {
    const r = (await get("a", "projects-budget", T.reports)).body as { data: Record<string, unknown>[]; today: string };
    expect(r.today).toBe("2026-03-15");
    expect(r.data).toHaveLength(1);
    // A open: 90 + 20 minutes to March 15 against 2 hours. March 2 to 15 has 10 working days of
    // the 21 from March 2 to 31 less the holiday on March 16: 10 / 21.
    expect(r.data[0]).toMatchObject({
      project: "A open",
      client: "A client",
      type: "hourly",
      hours_used: 1.83,
      budget_hours: 2,
      budget_source: "set",
      remaining_hours: 0.17,
      budget_used_share: 0.917,
      schedule_elapsed_share: 0.476,
      starts_on: "2026-03-02",
      ends_on: "2026-03-31",
      status: "projected_over",
      status_label: "Projected over",
    });
    expect(Object.keys(r.data[0]).filter((k) => /fee/.test(k))).toEqual([]);
  });

  it("adds the cap, fee to date and fee per hour with rates:read, and never cost or margin", async () => {
    const res = await get("a", "projects-budget", T.rates);
    const r = res.body as { data: Record<string, unknown>[] };
    // The member's 90 minutes at $120 and the admin's 20 minutes at no rate: $180 at rate.
    expect(r.data[0]).toMatchObject({ fee_cents: 50000, fee_kind: "cap", fee_to_date_cents: 18000, fee_to_date_source: "rate", fee_per_hour_cents: 9818 });
    expect(keysOf(res.body).filter((k) => /cost|margin/.test(k))).toEqual([]);
  });

  it("is for the service role only", async () => {
    await expect(db.asUser(f.a.users.owner, (sql) => sql("select * from public.api_project_budgets($1, '2026-03-15')", [f.a.workspaceId]))).rejects.toThrow(/permission denied/);
  });

  it("gives a member who has the manager flag on a project nothing from the app's projects report", async () => {
    await db.sql("update public.projects set type = 'fixed_fee' where id = $1", [f.a.assignedProjectId]);
    await db.sql("update public.project_members set is_manager = true where project_id = $1 and member_id = $2", [f.a.assignedProjectId, f.a.members.member]);
    try {
      const rows = await db.asUser(f.a.users.member, (sql) => sql("select * from public.report_project_budgets($1, '2026-03-15')", [f.a.workspaceId]));
      expect(rows).toEqual([]);
    } finally {
      await db.sql("update public.project_members set is_manager = false where project_id = $1 and member_id = $2", [f.a.assignedProjectId, f.a.members.member]);
      await db.sql("update public.projects set type = 'retainer' where id = $1", [f.a.assignedProjectId]);
    }
  });
});

describe("read API access", () => {
  it("keeps workspaces apart", async () => {
    expect((await get("b", "clients", T.reports)).status).toBe(401);
    expect((await get("a", "clients", T.b)).status).toBe(401);
    const b = (await get("b", "time-entries?from=2026-01-01&to=2026-12-31", T.b)).body as { data: { id: string }[] };
    expect(b.data.map((e) => e.id)).toEqual([f.b.entryId]);
    for (const path of READS) {
      const text = JSON.stringify((await get("a", path, T.people)).body);
      for (const id of [f.b.entryId, f.b.clientId, f.b.projectId, f.b.memberId]) expect(text).not.toContain(id);
    }
    // An id from the other workspace names nothing here.
    expect((await get("a", `time-entries?from=2026-01-01&to=2026-03-31&client=${f.b.clientId}`, T.reports)).status).toBe(400);
  });

  it("refuses a revoked token and a token whose creator is no longer an owner or admin", async () => {
    const revoked = await addToken(f.a.workspaceId, f.a.members.owner, "revoked", ["reports:read"]);
    expect((await get("a", "clients", revoked)).status).toBe(200);
    await db.sql("update public.api_tokens set revoked_at = now() where token_hash = $1", [sha(revoked)]);
    expect((await get("a", "clients", revoked)).status).toBe(401);

    const orphan = await addToken(f.a.workspaceId, f.a.members.manager, "orphan", ["reports:read"]).catch(() => null);
    // A manager cannot hold a token at all; a demoted admin's token stops.
    expect(orphan === null || (await get("a", "clients", orphan)).status === 401).toBe(true);
    const demoted = await addToken(f.a.workspaceId, f.a.members.admin, "demoted", ["reports:read"]);
    expect((await get("a", "clients", demoted)).status).toBe(200);
    await db.sql("update public.members set role = 'member' where id = $1", [f.a.members.admin]);
    expect((await get("a", "clients", demoted)).status).toBe(401);
    expect((await get("a", "clients", T.rates)).status).toBe(401);
    await db.sql("update public.members set role = 'admin' where id = $1", [f.a.members.admin]);
    // The revocation stays: the trigger revoked the admin's tokens when the role changed.
    expect((await get("a", "clients", demoted)).status).toBe(401);
    T.rates = await addToken(f.a.workspaceId, f.a.members.admin, "rates2", ["reports:read", "rates:read"]);
  });

  it("still reads while the workspace is scheduled for deletion", async () => {
    const schedule = (on: boolean) =>
      db.sql(
        `begin; select set_config('app.deletion_op', 'on', true);
         update public.workspaces set deletion_requested_at = ${on ? "now()" : "null"}, deletion_due_at = ${on ? "now() + interval '7 days'" : "null"} where id = '${f.b.workspaceId}';
         commit;`,
      );
    await schedule(true);
    expect((await db.sql("select deletion_requested_at from public.workspaces where id = $1", [f.b.workspaceId]))[0].deletion_requested_at).not.toBeNull();
    expect((await get("b", "time-entries?from=2026-01-01&to=2026-12-31", T.b)).status).toBe(200);
    await schedule(false);
  });

  it("checks every parameter", async () => {
    const bad: [string, RegExp][] = [
      ["time-entries", /from/],
      ["time-entries?from=2026-02-30&to=2026-03-01", /real date/],
      ["time-entries?from=2026-03-02&to=2026-03-01", /before/],
      ["time-entries?from=2024-01-01&to=2026-03-01", /731 days/],
      ["time-entries?from=2026-01-01&to=2026-01-31&per_page=501", /per_page/],
      ["time-entries?from=2026-01-01&to=2026-01-31&page=0", /page/],
      ["time-entries?from=2026-01-01&to=2026-01-31&page=1.5", /page/],
      ["time-entries?from=2026-01-01&to=2026-01-31&billable=yes", /billable/],
      ["time-entries?from=2026-01-01&to=2026-01-31&client=Nobody", /No client/],
      ["time-entries?from=2026-01-01&to=2026-01-31&sort=date", /Unknown parameter/],
      ["time-entries?from=2026-01-01&from=2026-01-02&to=2026-01-31", /once/],
      ["hours?from=2026-01-01&to=2026-01-31", /group/],
      ["hours?from=2026-01-01&to=2026-01-31&group=client&then=client", /differ/],
      ["hours?from=2026-01-01&to=2026-01-31&group=cost", /group/],
      ["retainers?month=2026-13", /month/],
      ["retainers", /month/],
      ["clients?include=cost", /Unknown parameter/],
    ];
    for (const [path, message] of bad) {
      const r = await get("a", path, T.reports);
      expect(r.status, path).toBe(400);
      expect((r.body as { error: string }).error, path).toMatch(message);
    }
    expect((await get("a", "costs", T.reports)).status).toBe(404);
    expect((await get("a", "clients", null)).status).toBe(401);
    expect((await get("a", "clients", "tt_unknownunknownunknownunknown")).status).toBe(401);
  });

  it("limits requests per token", async () => {
    const d = deps(2);
    expect((await get("a", "clients", T.reports, d)).status).toBe(200);
    expect((await get("a", "clients", T.reports, d)).status).toBe(200);
    const third = await get("a", "clients", T.reports, d);
    expect(third.status).toBe(429);
    expect(third.headers?.["Retry-After"]).toBe("60");
  });

  it("lets only the service role call the api functions, and refuses scopes the table does not know", async () => {
    for (const role of ["owner", "admin"] as const) {
      await expect(db.asUser(f.a.users[role], (sql) => sql("select * from public.api_clients($1)", [f.a.workspaceId]))).rejects.toThrow(/permission denied/);
      await expect(db.asUser(f.a.users[role], (sql) => sql("select * from public.api_time_entries($1, '2026-01-01', '2026-03-31')", [f.a.workspaceId]))).rejects.toThrow(/permission denied/);
    }
    await expect(addToken(f.a.workspaceId, f.a.members.owner, "costs", ["reports:read", "costs:read"])).rejects.toThrow(/scopes_check/);
    await expect(addToken(f.a.workspaceId, f.a.members.owner, "rates-alone", ["rates:read"])).rejects.toThrow(/scopes_check/);
  });

  it("leaves the app's report functions as they were for a signed-in person", async () => {
    const args = [f.a.workspaceId, "2026-01-01", "2026-03-31"];
    const member = await db.asUser(f.a.users.member, (sql) => sql("select * from public.report_time_entries($1, $2, $3)", args));
    // A member sees their own entries and no money.
    expect(member.every((r) => r.billable_rate_cents === null)).toBe(true);
    expect(new Set(member.map((r) => r.member_id))).toEqual(new Set([f.a.members.member]));
    const owner = await db.asUser(f.a.users.owner, (sql) => sql("select * from public.report_retainer_months($1, $2, $3)", args));
    expect(owner.every((r) => r.cost_cent_minutes !== null)).toBe(true);
    const admin = await db.asUser(f.a.users.admin, (sql) => sql("select * from public.report_retainer_months($1, $2, $3)", args));
    expect(admin.every((r) => r.cost_cent_minutes === null)).toBe(true);
  });
});
