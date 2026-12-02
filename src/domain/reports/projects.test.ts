import { describe, expect, it } from "vitest";
import {
  buildProjectsReport,
  projectAtEnd,
  projectFeeToDate,
  projectStatus,
  scheduleShare,
  workingDaysBetween,
  type ProjectBudgetSql,
} from "./projects";

// November 2026: the 1st is a Sunday, Monday the 2nd, Veterans Day Wednesday the 11th,
// Thanksgiving Thursday the 26th. October 2026: the 1st is a Thursday.

describe("workingDaysBetween", () => {
  it("counts weekdays, both ends included, without holidays", () => {
    expect(workingDaysBetween("2026-11-02", "2026-11-06")).toBe(5);
    expect(workingDaysBetween("2026-11-02", "2026-11-08")).toBe(5);
    expect(workingDaysBetween("2026-11-07", "2026-11-08")).toBe(0);
    expect(workingDaysBetween("2026-11-02", "2026-11-06", new Set(["2026-11-03"]))).toBe(4);
    // A holiday on a Saturday changes nothing.
    expect(workingDaysBetween("2026-11-02", "2026-11-08", new Set(["2026-11-07"]))).toBe(5);
    expect(workingDaysBetween("2026-11-06", "2026-11-02")).toBe(0);
  });
});

describe("scheduleShare", () => {
  it("is working days elapsed over working days in the schedule", () => {
    // Nov 2 to 13 has 10 working days; Nov 2 to 6 is 5 of them.
    expect(scheduleShare("2026-11-02", "2026-11-13", "2026-11-06")).toBe(0.5);
    // On Saturday the 7th still 5.
    expect(scheduleShare("2026-11-02", "2026-11-13", "2026-11-07")).toBe(0.5);
    // Veterans Day leaves 9 working days in the schedule.
    expect(scheduleShare("2026-11-02", "2026-11-13", "2026-11-06", new Set(["2026-11-11"]))).toBeCloseTo(5 / 9, 10);
  });

  it("is 0 before the start, 1 from the end date, null without both dates", () => {
    expect(scheduleShare("2026-11-02", "2026-11-13", "2026-10-30")).toBe(0);
    expect(scheduleShare("2026-11-02", "2026-11-13", "2026-11-13")).toBe(1);
    expect(scheduleShare("2026-11-02", "2026-11-13", "2026-12-01")).toBe(1);
    expect(scheduleShare(null, "2026-11-13", "2026-11-06")).toBeNull();
    expect(scheduleShare("2026-11-02", null, "2026-11-06")).toBeNull();
  });
});

describe("projectAtEnd", () => {
  it("uses the run rate in the first 20 working days", () => {
    // 10 hours in 5 working days; 5 working days left (Nov 9 to 13): 10 + 2 x 5 = 20 hours.
    expect(projectAtEnd({ usedMinutes: 600, last28Minutes: 600, start: "2026-11-02", end: "2026-11-13", today: "2026-11-06" })).toEqual({
      minutes: 1200,
      method: "run_rate",
    });
  });

  it("uses the pace of the last four weeks after 20 working days", () => {
    // Oct 1 to Nov 6: 22 + 5 = 27 working days. The 28 days from Oct 10 to Nov 6 hold 20 working
    // days and 40 hours: 2 hours a day. Nov 7 to 30 holds 16 working days: 100 + 32 = 132 hours.
    expect(projectAtEnd({ usedMinutes: 6000, last28Minutes: 2400, start: "2026-10-01", end: "2026-11-30", today: "2026-11-06" })).toEqual({
      minutes: 7920,
      method: "pace",
    });
    // Thanksgiving off: 15 working days left, 100 + 30 = 130 hours.
    expect(
      projectAtEnd({ usedMinutes: 6000, last28Minutes: 2400, start: "2026-10-01", end: "2026-11-30", today: "2026-11-06", holidays: new Set(["2026-11-26"]) }),
    ).toEqual({ minutes: 7800, method: "pace" });
  });

  it("projects the minutes used once the end date has passed, and nothing without dates or before the start", () => {
    expect(projectAtEnd({ usedMinutes: 900, last28Minutes: 0, start: "2026-10-01", end: "2026-10-30", today: "2026-11-06" })).toEqual({ minutes: 900, method: "ended" });
    expect(projectAtEnd({ usedMinutes: 900, last28Minutes: 0, start: "2026-10-01", end: null, today: "2026-11-06" })).toBeNull();
    expect(projectAtEnd({ usedMinutes: 0, last28Minutes: 0, start: null, end: "2026-12-31", today: "2026-11-06" })).toBeNull();
    expect(projectAtEnd({ usedMinutes: 0, last28Minutes: 0, start: "2026-11-09", end: "2026-12-31", today: "2026-11-06" })).toBeNull();
  });
});

describe("projectStatus", () => {
  const base = {
    usedMinutes: 3000,
    budgetMinutes: 6000,
    projectedMinutes: 6000 as number | null,
    scheduleShare: 0.5 as number | null,
    startsOn: "2026-10-01" as string | null,
    endsOn: "2026-11-30" as string | null,
    lastEntryOn: "2026-11-05" as string | null,
    today: "2026-11-06",
  };

  it("is over when used exceeds the budget, and not at the budget", () => {
    expect(projectStatus({ ...base, usedMinutes: 6001 })).toBe("over");
    expect(projectStatus({ ...base, usedMinutes: 6000, projectedMinutes: 6000, scheduleShare: 1 })).toBe("on_track");
  });

  it("is projected over above 105% of the budget, not at it", () => {
    // 105% of 6000 is 6300.
    expect(projectStatus({ ...base, projectedMinutes: 6301 })).toBe("projected_over");
    expect(projectStatus({ ...base, projectedMinutes: 6300 })).toBe("on_track");
  });

  it("is projected over when the budget share leads the schedule share by more than 15 points", () => {
    // 50% of the budget used. 34% of the schedule is 16 points behind; 35% is exactly 15.
    expect(projectStatus({ ...base, scheduleShare: 0.34 })).toBe("projected_over");
    expect(projectStatus({ ...base, scheduleShare: 0.35 })).toBe("on_track");
  });

  it("is past the end date when time was logged after it", () => {
    expect(projectStatus({ ...base, endsOn: "2026-10-31", lastEntryOn: "2026-11-03", projectedMinutes: 3000, scheduleShare: 1 })).toBe("past_end");
    expect(projectStatus({ ...base, endsOn: "2026-10-31", lastEntryOn: "2026-10-30", projectedMinutes: 3000, scheduleShare: 1 })).toBe("on_track");
    // Over budget wins.
    expect(projectStatus({ ...base, usedMinutes: 7000, endsOn: "2026-10-31", lastEntryOn: "2026-11-03" })).toBe("over");
  });

  it("has no hours budget without one, and is not started before the start date", () => {
    expect(projectStatus({ ...base, budgetMinutes: null })).toBe("no_budget");
    expect(projectStatus({ ...base, budgetMinutes: 0 })).toBe("no_budget");
    expect(projectStatus({ ...base, usedMinutes: 0, startsOn: "2026-11-09", projectedMinutes: null, scheduleShare: 0 })).toBe("not_started");
    expect(projectStatus({ ...base, budgetMinutes: null, startsOn: "2026-11-09" })).toBe("no_budget");
  });
});

describe("projectFeeToDate", () => {
  const month = (m: string, billableCm: number, billed: number | null) => ({
    month: m,
    minutes: 0,
    billable_minutes: 0,
    billable_cent_minutes: billableCm,
    cost_cent_minutes: null,
    billed_cents: billed,
  });

  it("takes a fixed-fee project's total fee, else what was billed", () => {
    expect(projectFeeToDate({ type: "fixed_fee", totalFeeCents: 1_200_000, months: [month("2026-10-01", 0, 500_000)] })).toEqual({ cents: 1_200_000, source: "total_fee" });
    expect(
      projectFeeToDate({ type: "fixed_fee", totalFeeCents: null, months: [month("2026-10-01", 0, 500_000), month("2026-11-01", 0, 300_000)] }),
    ).toEqual({ cents: 800_000, source: "billed" });
    expect(projectFeeToDate({ type: "fixed_fee", totalFeeCents: null, months: [month("2026-10-01", 0, null)] })).toEqual({ cents: null, source: "none" });
  });

  it("sums an hourly project's months by the revenue rule", () => {
    // October billed $1,000 (its hours at rate, $1,500, do not count); November 400 minutes at
    // $150 is 6,000,000 cent-minutes, $1,000. Together $2,000, billed and at rate.
    expect(
      projectFeeToDate({ type: "hourly", totalFeeCents: null, months: [month("2026-10-01", 9_000_000, 100_000), month("2026-11-01", 6_000_000, null)] }),
    ).toEqual({ cents: 200_000, source: "mixed" });
    expect(projectFeeToDate({ type: "hourly", totalFeeCents: null, months: [month("2026-11-01", 6_000_000, null)] })).toEqual({ cents: 100_000, source: "rate" });
    expect(projectFeeToDate({ type: "hourly", totalFeeCents: null, months: [] })).toEqual({ cents: null, source: "none" });
  });
});

describe("buildProjectsReport", () => {
  const row = (over: Partial<ProjectBudgetSql>): ProjectBudgetSql => ({
    project_id: "p",
    project_name: "Website",
    project_type: "fixed_fee",
    client_id: "c",
    client_name: "Example Client",
    budget_minutes: 6000,
    budget_minutes_source: "set",
    budget_cents: 1_200_000,
    starts_on: "2026-10-01",
    ends_on: "2026-11-30",
    minutes: 3000,
    billable_minutes: 2400,
    minutes_last_28: 1200,
    first_entry_on: "2026-10-02",
    last_entry_on: "2026-11-05",
    months: [
      { month: "2026-10-01", minutes: 1800, billable_minutes: 1500, billable_cent_minutes: 0, cost_cent_minutes: 1800 * 6000, billed_cents: null },
      { month: "2026-11-01", minutes: 1200, billable_minutes: 900, billable_cent_minutes: 0, cost_cent_minutes: 1200 * 6000, billed_cents: null },
    ],
    ...over,
  });

  it("computes fee per hour, cost and margin for an owner, and sorts by status", () => {
    const report = buildProjectsReport(
      [row({}), row({ project_id: "q", project_name: "Audit", budget_minutes: 2000 }), row({ project_id: "r", project_name: "Brand", budget_minutes: null, budget_minutes_source: null })],
      "2026-11-06",
      new Set(),
      [],
      true,
    );
    expect(report.rows.map((r) => [r.projectName, r.status])).toEqual([
      ["Audit", "over"],
      ["Brand", "no_budget"],
      ["Website", "on_track"],
    ]);
    const website = report.rows[2];
    // $12,000 over 50 hours is $240 an hour; cost 3000 minutes at $60 is $3,000; margin $9,000.
    expect(website.feePerHourCents).toBe(24_000);
    expect(website.feeSource).toBe("total_fee");
    expect(website.costCents).toBe(300_000);
    expect(website.marginCents).toBe(900_000);
    expect(website.budgetShare).toBe(0.5);
    expect(website.remainingMinutes).toBe(3000);
    expect(website.filter).toEqual({ from: "2026-10-01", to: "2026-11-06", projectIds: ["p"] });
    // Audit: 1000 minutes over, at the average cost of $60 an hour: $1,000.
    expect(report.rows[0].overCostCents).toBe(100_000);
  });

  it("leaves cost and margin null when the rows carry no cost", () => {
    const noCost = row({
      months: [{ month: "2026-10-01", minutes: 3000, billable_minutes: 2400, billable_cent_minutes: 0, cost_cent_minutes: null, billed_cents: null }],
    });
    const [r] = buildProjectsReport([noCost], "2026-11-06").rows;
    expect(r.costCents).toBeNull();
    expect(r.marginCents).toBeNull();
    expect(r.overCostCents).toBeNull();
    expect(r.feePerHourCents).toBe(24_000);
  });
});
