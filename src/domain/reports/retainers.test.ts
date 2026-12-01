import { describe, expect, it } from "vitest";
import {
  buildRetainersReport,
  computeAllotments,
  monthProgress,
  overageCostCentMinutes,
  projectedMinutes,
  retainerStatus,
  sortRetainerRows,
  type RetainerMonthSql,
} from "./retainers";

const month = (m: string, monthlyMinutes: number, rolloverMonths: number, usedMinutes: number) => ({
  month: m,
  monthlyMinutes,
  rolloverMonths,
  usedMinutes,
});

describe("computeAllotments", () => {
  it("carries nothing without rollover", () => {
    const out = computeAllotments([month("2026-08-01", 600, 0, 100), month("2026-09-01", 600, 0, 0)]);
    expect(out.map((m) => m.allottedMinutes)).toEqual([600, 600]);
  });

  it("adds unused minutes of the previous n months", () => {
    // Aug: 260 of 600 used, 340 left. Sep: 940 allotted, 480 used draws the 340 first, then 140
    // of Sep's own 600, leaving 460. Oct: 600 + 460 = 1060; 200 used comes out of Sep's 460.
    // Nov: Aug is too old; Sep 260 + Oct 600 + 600 = 1460.
    const out = computeAllotments([
      month("2026-08-01", 600, 2, 260),
      month("2026-09-01", 600, 2, 480),
      month("2026-10-01", 600, 2, 200),
      month("2026-11-01", 600, 2, 0),
    ]);
    expect(out.map((m) => [m.carriedInMinutes, m.allottedMinutes])).toEqual([
      [0, 600],
      [340, 940],
      [460, 1060],
      [860, 1460],
    ]);
  });

  it("draws on the oldest carried minutes first", () => {
    // M1 and M2 leave 100 each. M3 uses 150: 100 from M1, 50 from M2, none of its own.
    // M4 gets M2 50 + M3 100. M5 (M1 too old) gets M2 50 + M3 100 + M4 100.
    const out = computeAllotments([
      month("2026-01-01", 100, 3, 0),
      month("2026-02-01", 100, 3, 0),
      month("2026-03-01", 100, 3, 150),
      month("2026-04-01", 100, 3, 0),
      month("2026-05-01", 100, 3, 0),
    ]);
    expect(out.map((m) => m.carriedInMinutes)).toEqual([0, 100, 200, 150, 250]);
  });

  it("never carries a negative amount after an overage", () => {
    const out = computeAllotments([month("2026-01-01", 100, 1, 300), month("2026-02-01", 100, 1, 0)]);
    expect(out[1].carriedInMinutes).toBe(0);
    expect(out[1].allottedMinutes).toBe(100);
  });

  it("uses the receiving month's rollover setting", () => {
    const out = computeAllotments([month("2026-01-01", 100, 0, 0), month("2026-02-01", 100, 0, 0), month("2026-03-01", 100, 1, 0)]);
    expect(out.map((m) => m.carriedInMinutes)).toEqual([0, 0, 100]);
  });
});

describe("projection and status", () => {
  it("places today in the month", () => {
    expect(monthProgress("2026-10-01", "2026-10-14")).toEqual({
      phase: "current",
      workingDays: 22,
      elapsedWorkingDays: 10,
      workingDaysLeft: 12,
    });
    expect(monthProgress("2026-08-01", "2026-10-14")).toEqual({
      phase: "past",
      workingDays: 21,
      elapsedWorkingDays: 21,
      workingDaysLeft: 0,
    });
    expect(monthProgress("2026-11-01", "2026-10-14").phase).toBe("future");
  });

  it("projects used minutes over the working days elapsed", () => {
    const oct = monthProgress("2026-10-01", "2026-10-14");
    expect(projectedMinutes(1200, oct)).toBe(2640); // 1200 x 22 / 10
    expect(projectedMinutes(7, oct)).toBe(15); // 15.4
    expect(projectedMinutes(700, monthProgress("2026-08-01", "2026-10-14"))).toBe(700);
    expect(projectedMinutes(50, monthProgress("2026-11-01", "2026-10-14"))).toBeNull();
    // August 2026 starts on a Saturday: on the 1st no working day has passed.
    expect(projectedMinutes(30, monthProgress("2026-08-01", "2026-08-01"))).toBe(30);
  });

  it("picks the status", () => {
    const s = (usedMinutes: number, allottedMinutes: number, projected: number | null, workingDaysLeft: number) =>
      retainerStatus({ usedMinutes, allottedMinutes, projectedMinutes: projected, workingDaysLeft });
    expect(s(1001, 1000, 1001, 10)).toBe("over");
    expect(s(1000, 1000, 2000, 10)).toBe("projected_over");
    expect(s(500, 1000, 1050, 10)).toBe("on_track"); // exactly 5% over is not more than 5%
    expect(s(500, 1000, 1051, 10)).toBe("projected_over");
    expect(s(499, 1000, 499, 5)).toBe("under");
    expect(s(500, 1000, 500, 5)).toBe("on_track");
    expect(s(100, 1000, 100, 6)).toBe("on_track");
    expect(s(0, 1000, null, 22)).toBe("on_track");
  });

  it("gives a retainer with no hour allotment no hours set, never over or under", () => {
    const s = (usedMinutes: number, projected: number | null, workingDaysLeft: number) =>
      retainerStatus({ usedMinutes, allottedMinutes: 0, projectedMinutes: projected, workingDaysLeft });
    expect(s(305, 305, 0)).toBe("no_hours"); // 5.08 hours in a past month
    expect(s(305, 900, 12)).toBe("no_hours");
    expect(s(0, 0, 3)).toBe("no_hours");
  });

  it("prices overage at the month's average cost rate", () => {
    // 100 over of 700 used, which cost 4,200,000 cent-minutes: 100 x 6000.
    expect(overageCostCentMinutes(100, 700, 4_200_000)).toBe(600_000);
    expect(overageCostCentMinutes(0, 700, 4_200_000)).toBe(0);
  });

  it("sorts by status, then client", () => {
    const rows = [
      { status: "on_track" as const, clientName: "A", projectName: "x" },
      { status: "under" as const, clientName: "B", projectName: "x" },
      { status: "over" as const, clientName: "C", projectName: "x" },
      { status: "projected_over" as const, clientName: "D", projectName: "x" },
      { status: "over" as const, clientName: "B", projectName: "x" },
      { status: "no_hours" as const, clientName: "A", projectName: "x" },
    ];
    expect(sortRetainerRows(rows).map((r) => `${r.status} ${r.clientName}`)).toEqual([
      "over B",
      "over C",
      "projected_over D",
      "under B",
      "on_track A",
      "no_hours A",
    ]);
  });
});

describe("buildRetainersReport", () => {
  const row = (m: string, over: Partial<RetainerMonthSql> = {}): RetainerMonthSql => ({
    project_id: "p",
    project_name: "Retainer",
    client_id: "c",
    client_name: "Client",
    archived_on: null,
    month: m,
    terms_from: "2026-01-01",
    monthly_minutes: 600,
    monthly_fee_cents: 120_000,
    rollover_months: 0,
    minutes: 480,
    billable_minutes: 420,
    cost_cent_minutes: 2_000_000,
    ...over,
  });

  it("computes the money figures and rounds once", () => {
    const report = buildRetainersReport([row("2026-09-01")], "2026-09-01", "2026-10-14");
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0]).toMatchObject({
      allottedMinutes: 600,
      usedMinutes: 480,
      billableMinutes: 420,
      costCents: 33_333, // 2,000,000 / 60 = 33,333.33
      marginCents: 86_667, // (120,000 x 60 - 2,000,000) / 60 = 86,666.67
      effectiveHourlyRateCents: 15_000, // 120,000 x 60 / 480
      projectedMinutes: 480,
      status: "on_track",
      filters: {
        used: { from: "2026-09-01", to: "2026-09-30", projectIds: ["p"] },
        billable: { from: "2026-09-01", to: "2026-09-30", projectIds: ["p"], billable: true },
      },
    });
  });

  it("leaves money empty when fee or cost is hidden or missing", () => {
    const r = buildRetainersReport(
      [row("2026-09-01", { monthly_fee_cents: null, cost_cent_minutes: null })],
      "2026-09-01",
      "2026-10-14",
    ).rows[0];
    expect([r.costCents, r.marginCents, r.effectiveHourlyRateCents]).toEqual([null, null, null]);
  });

  it("drops a retainer archived before the month and lists trailing months", () => {
    const rows = ["2026-03-01", "2026-04-01", "2026-05-01", "2026-06-01", "2026-07-01", "2026-08-01", "2026-09-01"].map((m) =>
      row(m),
    );
    const report = buildRetainersReport(rows, "2026-09-01", "2026-10-14");
    expect(report.rows[0].trailing.map((t) => t.month)).toEqual([
      "2026-03-01",
      "2026-04-01",
      "2026-05-01",
      "2026-06-01",
      "2026-07-01",
      "2026-08-01",
    ]);
    expect(report.rows[0].trailing[0]).toMatchObject({ differenceMinutes: -120, result: "under" });
    const archived = rows.map((r) => ({ ...r, archived_on: "2026-08-20" }));
    expect(buildRetainersReport(archived, "2026-09-01", "2026-10-14").rows).toEqual([]);
    expect(buildRetainersReport(archived, "2026-08-01", "2026-10-14").rows).toHaveLength(1);
  });

  it("keeps fee per hour worked for a retainer with a fee and no hours, and shows no trailing months", () => {
    const rows = ["2026-07-01", "2026-08-01", "2026-09-01"].map((m) => row(m, { monthly_minutes: 0, minutes: 305 }));
    const r = buildRetainersReport(rows, "2026-09-01", "2026-10-14").rows[0];
    expect(r).toMatchObject({
      allottedMinutes: 0,
      usedMinutes: 305,
      status: "no_hours",
      effectiveHourlyRateCents: 23_607, // 120,000 x 60 / 305 = 23,606.56
      trailing: [],
    });
  });
});
