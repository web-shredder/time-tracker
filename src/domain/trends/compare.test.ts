// "Compare groups" on Agency health: each project group's months over its own projects.
import { describe, expect, it } from "vitest";
import { retainerHistories, type RetainerMonthSql } from "../reports/retainers";
import { compareGroups, compareHighlights, hoursGrowth } from "./compare";
import { monthRange } from "./range";
import type { ProjectMonth } from "./sql";

const pm = (projectId: string, month: string, minutes: number, billable: number, centMinutes: number, type: ProjectMonth["projectType"] = "hourly"): ProjectMonth => ({
  projectId,
  projectName: projectId,
  projectType: type,
  clientId: "c",
  clientName: "Client",
  month,
  minutes,
  billableMinutes: billable,
  billableCentMinutes: centMinutes,
  costCentMinutes: null,
  importedMinutes: 0,
});

describe("compareGroups", () => {
  const today = "2026-11-15";
  const range = monthRange("3", today);
  const projectMonths = [
    pm("site", "2026-09-01", 600, 600, 600 * 10_000),
    pm("site", "2026-10-01", 300, 150, 150 * 10_000),
    pm("seo", "2026-10-01", 120, 120, 120 * 12_000),
    pm("seo", "2026-11-01", 60, 60, 60 * 12_000),
  ];
  const groups = [
    { id: "g-web", name: "Websites", color: 2, projectIds: ["site"] },
    { id: "g-all", name: "Everything", color: 3, projectIds: ["site", "seo"] },
    { id: "g-none", name: "Empty", color: 4, projectIds: [] },
  ];
  const series = compareGroups({ range, today, projectMonths, histories: [], groups, targetPct: 75, costVisible: false });

  it("gives each group its own months over its projects", () => {
    const web = series[0];
    expect(web.months.map((m) => [m.month, m.partial, m.loggedMinutes, m.feeCents])).toEqual([
      ["2026-09-01", false, 600, 100_000],
      ["2026-10-01", false, 300, 25_000],
      ["2026-11-01", true, 0, 0],
    ]);
    expect(web.months[1].billableShare).toBe(0.5);
    expect(web.months[0].filter.projectGroupIds).toEqual(["g-web"]);
  });

  it("counts a project in each of its groups and totals complete months only", () => {
    // Fees $1,490 over 1,020 client minutes: 149,000 x 60 / 1,020 = 8,764.7, $87.65 an hour.
    // Hours: October's 420 against September's 600, down 30%.
    expect(series[1].totals).toEqual({
      loggedMinutes: 1020,
      billableMinutes: 870,
      billableShare: 870 / 1020,
      feeCents: 149_000,
      feePerHourCents: 8765,
      overMinutes: 0,
      growth: 420 / 600 - 1,
      growthMonths: 1,
    });
  });

  it("returns an empty group with zeros", () => {
    expect(series[2].totals).toMatchObject({ loggedMinutes: 0, billableMinutes: 0, billableShare: null, feeCents: 0, growth: null, overMinutes: 0 });
  });

  it("compares the last three complete months with the three before", () => {
    // 6 complete months: 100, 100, 100 then 120, 130, 110: 360 / 300 - 1 = 0.2.
    expect(hoursGrowth([100, 100, 100, 120, 130, 110])).toEqual({ growth: 360 / 300 - 1, months: 3 });
    // 5 months: the last 2 against the 2 before them: (90 + 110) / (50 + 50) - 1 = 1.
    expect(hoursGrowth([999, 50, 50, 90, 110])).toEqual({ growth: 1, months: 2 });
    expect(hoursGrowth([100])).toEqual({ growth: null, months: 0 });
    expect(hoursGrowth([0, 60])).toEqual({ growth: null, months: 1 });
  });

  it("finds the group with retainer hours over allotment and the fastest growing group", () => {
    // A retainer of 600 minutes a month at $3,000 used 700 in September and 650 in October: 150
    // minutes over in the complete months, $3,000 x 2 x 60 / 1,350 = $266.67 an hour worked.
    const retainer = (month: string, minutes: number): RetainerMonthSql => ({
      project_id: "ret",
      project_name: "Retainer",
      client_id: "c",
      client_name: "Client",
      archived_on: null,
      month,
      terms_from: "2026-01-01",
      monthly_minutes: 600,
      monthly_fee_cents: 300_000,
      rollover_months: 0,
      minutes,
      billable_minutes: minutes,
      cost_cent_minutes: null,
    });
    const histories = retainerHistories([retainer("2026-09-01", 700), retainer("2026-10-01", 650), retainer("2026-11-01", 100)]);
    const rows = [
      ...projectMonths,
      pm("ret", "2026-09-01", 700, 700, 0, "retainer"),
      pm("ret", "2026-10-01", 650, 650, 0, "retainer"),
      pm("ret", "2026-11-01", 100, 100, 0, "retainer"),
      pm("seo", "2026-09-01", 60, 60, 60 * 12_000),
    ];
    const out = compareGroups({
      range,
      today,
      projectMonths: rows,
      histories,
      groups: [
        { id: "g-ret", name: "Social", color: 1, projectIds: ["ret"] },
        { id: "g-seo", name: "Search", color: 2, projectIds: ["seo"] },
      ],
      targetPct: 75,
      costVisible: false,
    });
    expect(out[0].totals).toMatchObject({ overMinutes: 150, feePerHourCents: 26_667, growth: 650 / 700 - 1 });
    expect(out[0].months.map((m) => m.overMinutes)).toEqual([100, 50, 0]);
    // Search: 120 in October against 60 in September, up 100%.
    expect(out[1].totals.growth).toBe(1);
    expect(compareHighlights(out)).toEqual({
      growing: { name: "Search", growth: 1, months: 1 },
      overServiced: { name: "Social", overMinutes: 150, feePerHourCents: 26_667 },
    });
  });
});
