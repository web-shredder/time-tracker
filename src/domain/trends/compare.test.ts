// "Compare groups" on Agency health: each project group's months over its own projects.
import { describe, expect, it } from "vitest";
import { compareGroups } from "./compare";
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
    expect(series[1].totals).toEqual({ loggedMinutes: 1020, billableMinutes: 870, billableShare: 870 / 1020, feeCents: 149_000 });
  });

  it("returns an empty group with zeros", () => {
    expect(series[2].totals).toEqual({ loggedMinutes: 0, billableMinutes: 0, billableShare: null, feeCents: 0 });
  });
});
