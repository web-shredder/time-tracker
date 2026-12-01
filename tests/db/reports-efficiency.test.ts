import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildEfficiencyReport, type EfficiencyProjectSql } from "../../src/domain/reports/efficiency";
import { historyStart, retainerHistories, type RetainerMonthSql } from "../../src/domain/reports/retainers";
import { makeDb, type TestDb } from "./harness";
import { callAs, seedReports, type ReportFixture } from "./reports-fixture";

describe("Efficiency report", () => {
  let db: TestDb;
  let f: ReportFixture;

  beforeAll(async () => {
    db = await makeDb();
    f = await seedReports(db);
  });
  afterAll(async () => {
    await db.close();
  });

  const report = async (user: string, costVisible: boolean, allProjects = costVisible) => {
    const [projects, retainers] = await Promise.all([
      callAs<EfficiencyProjectSql>(db, user, "report_efficiency_projects", {
        p_ws: f.ws,
        p_from: "2026-08-01",
        p_to: "2026-10-31",
      }),
      callAs<RetainerMonthSql>(db, user, "report_retainer_months", {
        p_ws: f.ws,
        p_from: historyStart("2026-08-01"),
        p_to: "2026-10-31",
      }),
    ]);
    return buildEfficiencyReport({
      fromMonth: "2026-08-01",
      toMonth: "2026-10-01",
      projects,
      histories: retainerHistories(retainers),
      costVisible,
      allProjects,
    });
  };

  it("computes fees, cost and margin per client for the owner", async () => {
    const r = await report(f.users.owner, true);
    expect(r.totals).toMatchObject({ loggedMinutes: 4540, billableMinutes: 4160 });
    expect(r.totals.billableShare).toBeCloseTo(4160 / 4540, 10);
    expect(r.internal.map((i) => [i.projectName, i.minutes, i.nonBillableMinutes])).toEqual([["Internal ops", 180, 180]]);
    expect(r.clients.map((c) => c.clientName)).toEqual(["Acme", "Birch"]);
    // Acme: fees 200,000 + 200,000 + 300,000 + 4,500,000 / 60; cost 15,660,000 / 60;
    // margin per hour 30,840,000 / 2820; rate 46,500,000 / 2820; 100 minutes over in August at $60/h.
    expect(r.clients[0]).toMatchObject({
      minutes: 2820,
      billableMinutes: 2620,
      retainerFeeCents: 700_000,
      hourlyBillableCents: 75_000,
      feeCents: 775_000,
      costCents: 261_000,
      marginCents: 514_000,
      marginPerHourCents: 10_936,
      effectiveHourlyRateCents: 16_489,
      overAllotmentMinutes: 100,
      overAllotmentCostCents: 10_000,
    });
    // Birch: 3 x 150,000 in fees (the fixed fee is not a fee here); cost 7,420,000 / 60.
    expect(r.clients[1]).toMatchObject({
      minutes: 1540,
      retainerFeeCents: 450_000,
      hourlyBillableCents: 0,
      feeCents: 450_000,
      costCents: 123_667,
      marginCents: 326_333,
      marginPerHourCents: 12_714,
      effectiveHourlyRateCents: 17_532,
      overAllotmentMinutes: 0,
      overAllotmentCostCents: 0,
    });
    expect(r.clients[0].filters.hourly).toEqual({ from: "2026-08-01", to: "2026-10-31", projectIds: [f.projects.acmeSite] });
  });

  it("gives an admin the owner's report without cost or margin, sorted by fee per hour", async () => {
    const owner = await report(f.users.owner, true);
    const admin = await report(f.users.admin, false, true);
    expect(admin.totals).toEqual(owner.totals);
    expect(admin.internal).toEqual(owner.internal);
    const hidden = { costCents: null, peopleCostCents: null, aiCostCents: null, marginCents: null, marginPerHourCents: null, overAllotmentCostCents: null };
    const byFeePerHour = owner.clients
      .map((c) => ({ ...c, ...hidden }))
      .sort((a, b) => (a.effectiveHourlyRateCents ?? Infinity) - (b.effectiveHourlyRateCents ?? Infinity));
    expect(admin.clients).toEqual(byFeePerHour);
    // Asking for cost does not produce it: the database returns none to an admin.
    for (const c of (await report(f.users.admin, true)).clients) {
      expect([c.costCents, c.peopleCostCents, c.aiCostCents, c.marginCents, c.marginPerHourCents, c.overAllotmentCostCents]).toEqual([null, null, null, null, null, null]);
    }
  });

  it("gives a manager fees and minutes on managed projects, without cost or margin", async () => {
    const r = await report(f.users.manager, false);
    expect(r.totals).toMatchObject({ loggedMinutes: 2820, billableMinutes: 2620 });
    expect(r.internal).toEqual([]);
    expect(r.clients).toHaveLength(1);
    expect(r.clients[0]).toMatchObject({
      clientName: "Acme",
      feeCents: 775_000,
      effectiveHourlyRateCents: 16_489,
      costCents: null,
      marginCents: null,
      marginPerHourCents: null,
      overAllotmentMinutes: 100,
      overAllotmentCostCents: null,
    });
  });

  it("gives a member nothing", async () => {
    const r = await report(f.users.member, false);
    expect(r.clients).toEqual([]);
    expect(r.totals.loggedMinutes).toBe(0);
  });
});
