import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeDb, type Row, type TestDb } from "./harness";
import { callAs, seedReports, type ReportFixture } from "./reports-fixture";

// Who gets which figures from each report function. Money columns:
//   billable  report_time_groups.billable_cent_minutes, report_time_entries.billable_rate_cents,
//             report_efficiency_projects.billable_cent_minutes
//   fees      report_retainer_months.monthly_fee_cents
//   cost      report_retainer_months.cost_cent_minutes, report_efficiency_projects.cost_cent_minutes
//             (owner only, migration 0012)

describe("report access", () => {
  let db: TestDb;
  let f: ReportFixture;

  beforeAll(async () => {
    db = await makeDb();
    f = await seedReports(db);
  });
  afterAll(async () => {
    await db.close();
  });

  const range = { p_from: "2026-08-01", p_to: "2026-10-31" };
  const all = (ws: string): [string, Record<string, unknown>][] => [
    ["report_retainer_months", { p_ws: ws, ...range }],
    ["report_time_groups", { p_ws: ws, ...range, p_group1: "client" }],
    ["report_time_entries", { p_ws: ws, ...range }],
    ["report_capacity", { p_ws: ws, ...range, p_period: "month" }],
    ["report_budget_projects", { p_ws: ws, ...range }],
    ["report_efficiency_projects", { p_ws: ws, ...range }],
  ];
  const call = (user: string, fn: string, args: Record<string, unknown>) => callAs<Row>(db, user, fn, args);
  const column = (rows: Row[], name: string) => rows.map((r) => r[name]);

  it("gives a member no money figures", async () => {
    const u = f.users.member;
    expect(await call(u, "report_retainer_months", { p_ws: f.ws, ...range })).toEqual([]);
    expect(await call(u, "report_efficiency_projects", { p_ws: f.ws, ...range })).toEqual([]);
    expect(await call(u, "report_budget_projects", { p_ws: f.ws, ...range })).toEqual([]);
    const groups = await call(u, "report_time_groups", { p_ws: f.ws, ...range, p_group1: "client" });
    expect(groups.length).toBeGreaterThan(0);
    expect(new Set(column(groups, "billable_cent_minutes"))).toEqual(new Set([null]));
    const entries = await call(u, "report_time_entries", { p_ws: f.ws, ...range });
    expect(entries).toHaveLength(5);
    expect(new Set(column(entries, "billable_rate_cents"))).toEqual(new Set([null]));
  });

  it("gives a manager billable figures and fees but no cost", async () => {
    const u = f.users.manager;
    const retainers = await call(u, "report_retainer_months", { p_ws: f.ws, ...range });
    expect(retainers.length).toBe(3);
    expect(column(retainers, "monthly_fee_cents")).toEqual([200000, 200000, 300000]);
    expect(new Set(column(retainers, "cost_cent_minutes"))).toEqual(new Set([null]));
    const efficiency = await call(u, "report_efficiency_projects", { p_ws: f.ws, ...range });
    expect(efficiency.map((r) => [r.project_name, r.billable_cent_minutes, r.cost_cent_minutes])).toEqual([
      ["Acme retainer", 31_200_000, null],
      ["Acme site build", 4_500_000, null],
    ]);
    const entries = await call(u, "report_time_entries", { p_ws: f.ws, ...range });
    expect(entries.every((r) => typeof r.billable_rate_cents === "number")).toBe(true);
    expect(await call(u, "report_budget_projects", { p_ws: f.ws, ...range })).toEqual([]);
  });

  it("gives an owner cost", async () => {
    const u = f.users.owner;
    const retainers = await call(u, "report_retainer_months", { p_ws: f.ws, ...range });
    expect(retainers.every((r) => typeof r.cost_cent_minutes === "number")).toBe(true);
    const efficiency = await call(u, "report_efficiency_projects", { p_ws: f.ws, ...range });
    expect(efficiency.find((r) => r.project_name === "Birch launch")).toMatchObject({
      billable_cent_minutes: 9_000_000,
      cost_cent_minutes: 3_600_000,
    });
  });

  it("gives an admin billable figures and fees but no cost", async () => {
    const u = f.users.admin;
    const retainers = await call(u, "report_retainer_months", { p_ws: f.ws, ...range });
    expect(retainers.length).toBeGreaterThan(0);
    expect(retainers.every((r) => typeof r.monthly_fee_cents === "number")).toBe(true);
    expect(new Set(column(retainers, "cost_cent_minutes"))).toEqual(new Set([null]));
    const efficiency = await call(u, "report_efficiency_projects", { p_ws: f.ws, ...range });
    expect(efficiency.find((r) => r.project_name === "Birch launch")).toMatchObject({
      billable_cent_minutes: 9_000_000,
      cost_cent_minutes: null,
    });
  });

  it("gives a member of another workspace nothing", async () => {
    for (const [fn, args] of all(f.ws)) {
      expect(await call(f.users.outsider, fn, args), fn).toEqual([]);
    }
    // And the other workspace's own data stays out of this workspace's reports.
    const entries = await call(f.users.owner, "report_time_entries", { p_ws: f.ws, ...range });
    expect(entries.some((r) => r.note === "Other")).toBe(false);
  });

  it("refuses the functions to anonymous callers", async () => {
    const rows = await db.sql(
      `select has_function_privilege('anon', 'public.report_capacity(uuid, date, date, text)', 'execute') as anon,
              has_function_privilege('authenticated', 'public.report_capacity(uuid, date, date, text)', 'execute') as auth`,
    );
    expect(rows[0]).toEqual({ anon: false, auth: true });
  });

  it("hands manager billable rates only to managers", async () => {
    const count = (user: string) =>
      db.asUser(user, async (sql) => {
        const rows = await sql(
          "select count(*)::int as n from app.manager_billable_rates($1, '2026-08-01', '2026-10-31')",
          [f.ws],
        );
        return rows[0].n;
      });
    // Max's own 5 entries plus the 8 on Acme retainer and Acme site build, 2 of them his.
    expect(await count(f.users.manager)).toBe(11);
    expect(await count(f.users.member)).toBe(0);
    expect(await count(f.users.owner)).toBe(0);
    expect(await count(f.users.outsider)).toBe(0);
  });
});
