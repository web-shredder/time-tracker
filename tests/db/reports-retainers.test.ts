import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { monthEndOf } from "../../src/domain/reports/dates";
import { buildRetainersReport, historyStart, type RetainerMonthSql } from "../../src/domain/reports/retainers";
import { makeDb, type TestDb } from "./harness";
import { callAs, seedReports, TODAY, type ReportFixture } from "./reports-fixture";

describe("Retainers report", () => {
  let db: TestDb;
  let f: ReportFixture;

  beforeAll(async () => {
    db = await makeDb();
    f = await seedReports(db);
  });
  afterAll(async () => {
    await db.close();
  });

  const report = async (user: string, month: string) => {
    const rows = await callAs<RetainerMonthSql>(db, user, "report_retainer_months", {
      p_ws: f.ws,
      p_from: historyStart(month),
      p_to: monthEndOf(month),
    });
    return buildRetainersReport(rows, month, TODAY);
  };

  it("returns one row per retainer month with the terms that apply", async () => {
    const rows = await callAs<RetainerMonthSql>(db, f.users.owner, "report_retainer_months", {
      p_ws: f.ws,
      p_from: "2026-06-01",
      p_to: "2026-10-31",
    });
    const acme = rows.filter((r) => r.project_id === f.projects.acmeRetainer);
    // July and August use the July terms; September too, because the new terms start on the 15th.
    expect(acme.map((r) => [r.month, r.terms_from, r.monthly_minutes, r.minutes, r.cost_cent_minutes])).toEqual([
      ["2026-07-01", "2026-07-01", 600, 0, 0],
      ["2026-08-01", "2026-07-01", 600, 700, 4_200_000],
      ["2026-09-01", "2026-07-01", 600, 500, 2_850_000],
      ["2026-10-01", "2026-09-15", 1200, 1200, 7_050_000],
    ]);
    const birch = rows.filter((r) => r.project_id === f.projects.birchRetainer);
    // Birch starts on 10 August, so August uses its first terms row. August keeps Max's closed
    // cost of $50/h: 200 x 4000 + 60 x 5000.
    expect(birch.map((r) => [r.month, r.minutes, r.billable_minutes, r.cost_cent_minutes])).toEqual([
      ["2026-08-01", 260, 260, 1_100_000],
      ["2026-09-01", 480, 480, 1_920_000],
      ["2026-10-01", 200, 200, 800_000],
    ]);
  });

  it("builds October for the owner", async () => {
    const r = await report(f.users.owner, "2026-10-01");
    expect(r.progress).toEqual({ phase: "current", workingDays: 22, elapsedWorkingDays: 10, workingDaysLeft: 12 });
    expect(r.rows.map((row) => row.projectName)).toEqual(["Acme retainer", "Birch retainer"]);
    const [acme, birch] = r.rows;
    expect(acme).toMatchObject({
      clientName: "Acme",
      termsFrom: "2026-09-15",
      baseMinutes: 1200,
      carriedInMinutes: 0,
      allottedMinutes: 1200,
      usedMinutes: 1200,
      billableMinutes: 1200,
      monthlyFeeCents: 300_000,
      costCents: 117_500, // (900 x 6000 + 300 x 5500) / 60
      projectedMinutes: 2640, // 1200 x 22 / 10
      effectiveHourlyRateCents: 15_000, // 300,000 x 60 / 1200
      marginCents: 182_500,
      status: "projected_over",
    });
    expect(acme.trailing.map((t) => [t.month, t.allottedMinutes, t.usedMinutes, t.differenceMinutes, t.result])).toEqual([
      ["2026-07-01", 600, 0, -600, "under"],
      ["2026-08-01", 600, 700, 100, "over"],
      ["2026-09-01", 600, 500, -100, "under"],
    ]);
    expect(acme.filters.used).toEqual({ from: "2026-10-01", to: "2026-10-31", projectIds: [f.projects.acmeRetainer] });
    // Birch: 600 + 460 carried from September (340 August minutes went first in September).
    expect(birch).toMatchObject({
      baseMinutes: 600,
      carriedInMinutes: 460,
      allottedMinutes: 1060,
      usedMinutes: 200,
      costCents: 13_333, // 800,000 / 60
      marginCents: 136_667, // (9,000,000 - 800,000) / 60
      effectiveHourlyRateCents: 45_000,
      projectedMinutes: 440,
      status: "on_track",
    });
    expect(birch.trailing.map((t) => [t.month, t.allottedMinutes, t.usedMinutes])).toEqual([
      ["2026-08-01", 600, 260],
      ["2026-09-01", 940, 480],
    ]);
  });

  it("builds closed August: over first, then under", async () => {
    const r = await report(f.users.owner, "2026-08-01");
    expect(r.rows.map((row) => [row.projectName, row.status, row.projectedMinutes])).toEqual([
      ["Acme retainer", "over", 700],
      ["Birch retainer", "under", 260],
    ]);
    expect(r.rows[0]).toMatchObject({ costCents: 70_000, marginCents: 130_000, effectiveHourlyRateCents: 17_143 });
    // Max's August hour keeps the $50 cost rate after the change to $55.
    expect(r.rows[1]).toMatchObject({ costCents: 18_333, marginCents: 131_667, effectiveHourlyRateCents: 34_615 });
  });

  it("builds future November without a projection", async () => {
    const r = await report(f.users.owner, "2026-11-01");
    expect(r.rows.map((row) => [row.projectName, row.allottedMinutes, row.carriedInMinutes, row.projectedMinutes, row.status])).toEqual([
      ["Acme retainer", 1200, 0, null, "on_track"],
      // September's 260 left after October, plus October's 600; August is too old.
      ["Birch retainer", 1460, 860, null, "on_track"],
    ]);
  });

  it("gives a manager their retainers with fees and no cost", async () => {
    const r = await report(f.users.manager, "2026-10-01");
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({
      projectName: "Acme retainer",
      usedMinutes: 1200,
      monthlyFeeCents: 300_000,
      effectiveHourlyRateCents: 15_000,
      costCents: null,
      marginCents: null,
    });
  });

  it("gives a member nothing", async () => {
    expect((await report(f.users.member, "2026-10-01")).rows).toEqual([]);
  });

  it("gives an admin the owner's figures without cost and margin", async () => {
    const owner = await report(f.users.owner, "2026-10-01");
    expect(owner.rows.every((row) => row.costCents !== null && row.marginCents !== null)).toBe(true);
    const withoutCost = { ...owner, rows: owner.rows.map((row) => ({ ...row, costCents: null, marginCents: null })) };
    expect(await report(f.users.admin, "2026-10-01")).toEqual(withoutCost);
  });
});
