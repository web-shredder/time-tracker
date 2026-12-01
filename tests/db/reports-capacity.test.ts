import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildCapacity,
  buildMissingTime,
  buildSoldVsDeliverable,
  type BudgetProjectSql,
  type CapacitySql,
} from "../../src/domain/reports/capacity";
import { historyStart, retainerHistories, type RetainerMonthSql } from "../../src/domain/reports/retainers";
import { makeDb, type TestDb } from "./harness";
import { callAs, seedReports, TODAY, type ReportFixture } from "./reports-fixture";

describe("Capacity report", () => {
  let db: TestDb;
  let f: ReportFixture;

  beforeAll(async () => {
    db = await makeDb();
    f = await seedReports(db);
  });
  afterAll(async () => {
    await db.close();
  });

  const capacity = (user: string, from: string, to: string, period: string) =>
    callAs<CapacitySql>(db, user, "report_capacity", { p_ws: f.ws, p_from: from, p_to: to, p_period: period });

  it("computes each person's months for the owner", async () => {
    const rows = await capacity(f.users.owner, "2026-08-01", "2026-10-31", "month");
    const report = buildCapacity(rows, { from: "2026-08-01", to: "2026-10-31", period: "month", today: TODAY });
    expect(report.periods.map((p) => p.start)).toEqual(["2026-08-01", "2026-09-01", "2026-10-01"]);
    const cell = (name: string) =>
      report.people
        .find((p) => p.name === name)!
        .cells.map((c) => c && [c.baseMinutes, c.timeOffMinutes, c.availableMinutes, c.loggedMinutes, c.billableMinutes]);
    // August 21 weekdays, September 22, October 22.
    expect(cell("Olive")).toEqual([
      [10080, 0, 10080, 820, 700],
      [10560, 0, 10560, 800, 600],
      [10560, 0, 10560, 960, 960],
    ]);
    expect(cell("Max")).toEqual([
      [8400, 0, 8400, 60, 60],
      [8800, 0, 8800, 360, 300],
      [8800, 400, 8400, 300, 300],
    ]);
    expect(cell("Mia")).toEqual([
      [5040, 240, 4800, 200, 200],
      [5280, 0, 5280, 600, 600],
      [5280, 0, 5280, 200, 200],
    ]);
    // Arlo, archived on 15 September, counts only in August, where he logged time.
    expect(cell("Arlo")).toEqual([[10080, 0, 10080, 240, 240], null, null]);
    const ada = report.people.find((p) => p.name === "Ada")!;
    expect(ada.total.utilization).toBeNull();
    expect(report.people.map((p) => p.name)).toEqual(["Ada", "Arlo", "Max", "Mia", "Olive"]);

    const olive = report.people.find((p) => p.name === "Olive")!;
    expect(olive.total.utilization).toBeCloseTo(2260 / 31200, 10);
    expect(olive.cells[2]!.filters.timeOff).toEqual({
      from: "2026-10-01",
      to: "2026-10-31",
      memberIds: [f.people.olive],
      projectTypes: ["time_off"],
    });

    expect(report.totals.cells.map((c) => [c.baseMinutes, c.timeOffMinutes, c.availableMinutes, c.loggedMinutes, c.billableMinutes])).toEqual([
      [33600, 240, 33360, 1320, 1200],
      [24640, 0, 24640, 1760, 1500],
      [24640, 400, 24240, 1460, 1460],
    ]);
    expect(report.totals.total).toMatchObject({
      baseMinutes: 82880,
      timeOffMinutes: 640,
      availableMinutes: 82240,
      loggedMinutes: 4540,
      billableMinutes: 4160,
    });
    expect(report.totals.total.utilization).toBeCloseTo(4160 / 82240, 10);
  });

  it("pro-rates weeks cut by the range", async () => {
    // Weeks start on Monday. The range starts Thursday 1 October: that week counts Thursday and Friday.
    const rows = await capacity(f.users.owner, "2026-10-01", "2026-10-11", "week");
    const report = buildCapacity(rows, { from: "2026-10-01", to: "2026-10-11", period: "week", today: TODAY });
    expect(report.periods).toEqual([
      { start: "2026-09-28", from: "2026-10-01", to: "2026-10-04" },
      { start: "2026-10-05", from: "2026-10-05", to: "2026-10-11" },
    ]);
    const olive = report.people.find((p) => p.name === "Olive")!;
    expect(olive.cells.map((c) => c && [c.baseMinutes, c.loggedMinutes])).toEqual([
      [960, 0],
      [2400, 960],
    ]);
  });

  it("shows a manager or member only their own row", async () => {
    for (const [user, member] of [
      [f.users.manager, f.people.max],
      [f.users.member, f.people.mia],
    ]) {
      const rows = await capacity(user, "2026-08-01", "2026-10-31", "month");
      expect(new Set(rows.map((r) => r.member_id))).toEqual(new Set([member]));
    }
  });

  it("compares sold with deliverable minutes for this month and the next two", async () => {
    const [retainers, budgets, cap] = await Promise.all([
      callAs<RetainerMonthSql>(db, f.users.owner, "report_retainer_months", {
        p_ws: f.ws,
        p_from: historyStart("2026-10-01"),
        p_to: "2026-12-31",
      }),
      callAs<BudgetProjectSql>(db, f.users.owner, "report_budget_projects", {
        p_ws: f.ws,
        p_from: "2026-10-01",
        p_to: "2026-12-31",
      }),
      capacity(f.users.owner, "2026-10-01", "2026-12-31", "month"),
    ]);
    expect(budgets.map((b) => [b.project_name, b.budget_minutes, b.logged_minutes, b.first_entry_on, b.last_entry_on])).toEqual([
      ["Acme site build", 3000, 420, "2026-08-06", "2026-10-08"],
      ["Birch launch", 2400, 600, "2026-09-15", "2026-09-15"],
    ]);
    const sold = buildSoldVsDeliverable({
      currentMonth: "2026-10-01",
      today: TODAY,
      histories: retainerHistories(retainers),
      budgets,
      capacity: cap,
      billableTargetPct: 75,
    });
    // Retainers: October counts Birch's carried minutes (1060); later months count 600.
    // Budgets: Acme site 2580 left over Oct-Dec = 860 a month; Birch launch 1800 over Oct-Nov = 900.
    // Available: October 10560 + 8400 + 5280 = 24240; November 10080 + 8400 + 4800 = 23280;
    // December 11040 + 9200 + 5520 = 25760. Arlo is archived and left out of these months.
    expect(sold.map((m) => [m.month, m.retainerMinutes, m.budgetMinutes, m.soldMinutes, m.availableMinutes, m.deliverableMinutes, m.differenceMinutes])).toEqual([
      ["2026-10-01", 2260, 1760, 4020, 24240, 18180, 14160],
      ["2026-11-01", 1800, 1760, 3560, 23280, 17460, 13900],
      ["2026-12-01", 1800, 860, 2660, 25760, 19320, 16660],
    ]);
    const site = sold[0].lines.find((l) => l.projectId === f.projects.acmeSite)!;
    expect(site.loggedFilter).toEqual({ from: "2026-08-06", to: "2026-10-08", projectIds: [f.projects.acmeSite] });
  });

  it("gives budget projects to owner and admin only", async () => {
    const call = (user: string) =>
      callAs(db, user, "report_budget_projects", { p_ws: f.ws, p_from: "2026-10-01", p_to: "2026-12-31" });
    expect(await call(f.users.admin)).toHaveLength(2);
    expect(await call(f.users.manager)).toEqual([]);
    expect(await call(f.users.member)).toEqual([]);
  });

  it("lists missing weekdays for the Team screen", async () => {
    const rows = await capacity(f.users.owner, "2026-10-05", "2026-10-11", "day");
    const people = buildMissingTime(rows, "2026-10-05", TODAY);
    expect(people.map((p) => [p.name, p.loggedMinutes, p.timeOffMinutes, p.weeklyCapacityMinutes, p.missingDays])).toEqual([
      ["Ada", 0, 0, 0, []],
      ["Max", 700, 400, 2000, ["2026-10-05", "2026-10-07", "2026-10-08"]],
      ["Mia", 200, 0, 1200, ["2026-10-05", "2026-10-06", "2026-10-08", "2026-10-09"]],
      ["Olive", 960, 0, 2400, ["2026-10-06", "2026-10-07", "2026-10-09"]],
    ]);
    // Days after today are not missing yet.
    const early = buildMissingTime(rows, "2026-10-05", "2026-10-06");
    expect(early.find((p) => p.name === "Mia")!.missingDays).toEqual(["2026-10-05", "2026-10-06"]);
  });
});
