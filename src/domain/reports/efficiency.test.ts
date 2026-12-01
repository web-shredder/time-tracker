import { describe, expect, it } from "vitest";
import { buildEfficiencyReport, type EfficiencyProjectSql } from "./efficiency";
import { retainerHistories, type RetainerMonthSql } from "./retainers";

const project = (over: Partial<EfficiencyProjectSql>): EfficiencyProjectSql => ({
  project_id: "p",
  project_name: "P",
  project_type: "hourly",
  client_id: "c1",
  client_name: "Acme",
  minutes: 0,
  billable_minutes: 0,
  billable_cent_minutes: 0,
  cost_cent_minutes: 0,
  ...over,
});

const retainerMonth = (month: string, minutes: number, cost: number | null): RetainerMonthSql => ({
  project_id: "r",
  project_name: "Retainer",
  client_id: "c1",
  client_name: "Acme",
  archived_on: null,
  month,
  terms_from: "2026-01-01",
  monthly_minutes: 600,
  monthly_fee_cents: 100_000,
  rollover_months: 0,
  minutes,
  billable_minutes: minutes,
  cost_cent_minutes: cost,
});

describe("buildEfficiencyReport", () => {
  // Acme in September: a retainer with a $1,000 fee, 660 minutes used (60 over 600) costing
  // 3,960,000 cent-minutes ($60/h), and an hourly project with 120 minutes billed at $150/h
  // (1,800,000 cent-minutes) costing 720,000. Internal: 90 minutes, none billable.
  const projects = [
    project({ project_id: "r", project_type: "retainer", minutes: 660, billable_minutes: 600, billable_cent_minutes: 9_000_000, cost_cent_minutes: 3_960_000 }),
    project({ project_id: "h", minutes: 120, billable_minutes: 120, billable_cent_minutes: 1_800_000, cost_cent_minutes: 720_000 }),
    project({ project_id: "i", project_name: "Ops", project_type: "internal", client_id: "c9", client_name: "Us", minutes: 90 }),
    project({ project_id: "o", project_type: "time_off", client_id: "c9", client_name: "Us", minutes: 480 }),
  ];
  const histories = retainerHistories([retainerMonth("2026-09-01", 660, 3_960_000)]);

  it("computes fees, cost, margin and overage for an owner", () => {
    const report = buildEfficiencyReport({ fromMonth: "2026-09-01", toMonth: "2026-09-01", projects, histories, costVisible: true });
    expect(report.totals).toMatchObject({ loggedMinutes: 870, billableMinutes: 720 });
    expect(report.totals.billableShare).toBeCloseTo(720 / 870, 10);
    expect(report.internal).toEqual([
      {
        projectId: "i",
        projectName: "Ops",
        clientName: "Us",
        minutes: 90,
        nonBillableMinutes: 90,
        filter: { from: "2026-09-01", to: "2026-09-30", projectIds: ["i"], billable: false },
      },
    ]);
    // fees = 100,000 + 1,800,000 / 60 = 130,000; cost = 4,680,000 / 60 = 78,000;
    // margin 52,000; per hour: 3,120,000 / 780 = 4,000; rate: 7,800,000 / 780 = 10,000;
    // overage 60 x 3,960,000 / 660 = 360,000 cent-minutes = 6,000.
    expect(report.clients).toEqual([
      expect.objectContaining({
        clientName: "Acme",
        minutes: 780,
        retainerFeeCents: 100_000,
        hourlyBillableCents: 30_000,
        feeCents: 130_000,
        costCents: 78_000,
        marginCents: 52_000,
        marginPerHourCents: 4_000,
        effectiveHourlyRateCents: 10_000,
        overAllotmentMinutes: 60,
        overAllotmentCostCents: 6_000,
        filters: {
          minutes: { from: "2026-09-01", to: "2026-09-30", projectIds: ["r", "h"] },
          hourly: { from: "2026-09-01", to: "2026-09-30", projectIds: ["h"] },
        },
      }),
    ]);
  });

  it("hides cost and margin from a manager", () => {
    const hidden = projects.map((p) => ({ ...p, cost_cent_minutes: null }));
    const report = buildEfficiencyReport({
      fromMonth: "2026-09-01",
      toMonth: "2026-09-01",
      projects: hidden,
      histories: retainerHistories([retainerMonth("2026-09-01", 660, null)]),
      costVisible: false,
    });
    expect(report.clients[0]).toMatchObject({
      feeCents: 130_000,
      costCents: null,
      marginCents: null,
      marginPerHourCents: null,
      overAllotmentMinutes: 60,
      overAllotmentCostCents: null,
    });
  });

  it("sorts clients by margin per hour, lowest first", () => {
    const report = buildEfficiencyReport({
      fromMonth: "2026-09-01",
      toMonth: "2026-09-01",
      projects: [
        project({ project_id: "a", client_id: "a", client_name: "A", minutes: 60, billable_cent_minutes: 600_000, cost_cent_minutes: 60_000 }),
        project({ project_id: "b", client_id: "b", client_name: "B", minutes: 60, billable_cent_minutes: 300_000, cost_cent_minutes: 60_000 }),
      ],
      histories: [],
      costVisible: true,
    });
    expect(report.clients.map((c) => [c.clientName, c.marginPerHourCents])).toEqual([
      ["B", 4_000],
      ["A", 9_000],
    ]);
  });
});
