import { describe, expect, it } from "vitest";
import {
  availableMinutes,
  baseCapacityMinutes,
  budgetMonths,
  buildCapacity,
  buildMissingTime,
  countsInPeriod,
  deliverableMinutes,
  periodSpan,
  personCapacity,
  spreadEvenly,
  utilization,
  type CapacitySql,
} from "./capacity";

describe("capacity formulas", () => {
  it("clips a period to the range", () => {
    expect(periodSpan("2026-09-28", "week", "2026-10-01", "2026-10-31")).toEqual({
      start: "2026-09-28",
      from: "2026-10-01",
      to: "2026-10-04",
    });
    expect(periodSpan("2026-10-01", "month", "2026-10-01", "2026-10-14")).toEqual({
      start: "2026-10-01",
      from: "2026-10-01",
      to: "2026-10-14",
    });
  });

  it("pro-rates base capacity and stops it at the archive date", () => {
    // October 1-4 2026: Thursday and Friday count.
    expect(baseCapacityMinutes(2400, { from: "2026-10-01", to: "2026-10-04" }, null)).toBe(960);
    // Archived on Wednesday the 7th: Monday the 5th and Tuesday the 6th count.
    expect(baseCapacityMinutes(2400, { from: "2026-10-05", to: "2026-10-11" }, "2026-10-07")).toBe(960);
  });

  it("computes available minutes and utilization", () => {
    expect(availableMinutes(8800, 400)).toBe(8400);
    expect(availableMinutes(480, 600)).toBe(0);
    expect(utilization(960, 10560)).toBeCloseTo(0.090909, 5);
    expect(utilization(60, 0)).toBeNull();
  });

  it("counts an archived person only in started periods where they logged time", () => {
    expect(countsInPeriod(null, "2027-01-01", "2026-10-14", 0)).toBe(true);
    expect(countsInPeriod("2026-09-15", "2026-08-01", "2026-10-14", 3)).toBe(true);
    expect(countsInPeriod("2026-09-15", "2026-09-01", "2026-10-14", 0)).toBe(false);
    expect(countsInPeriod("2026-09-15", "2026-11-01", "2026-10-14", 1)).toBe(false);
  });

  it("spreads a budget evenly over the remaining months", () => {
    expect(spreadEvenly(10, 3)).toEqual([4, 3, 3]);
    expect(spreadEvenly(2580, 3)).toEqual([860, 860, 860]);
    expect(spreadEvenly(5, 0)).toEqual([]);
    expect(budgetMonths("2026-10-01", "2026-09-01", "2026-11-30")).toEqual(["2026-10-01", "2026-11-01"]);
    expect(budgetMonths("2026-10-01", "2026-12-15", "2027-01-10")).toEqual(["2026-12-01", "2027-01-01"]);
    expect(budgetMonths("2026-10-01", null, "2026-09-30")).toEqual([]);
  });

  it("takes the billable target share of available minutes", () => {
    expect(deliverableMinutes(24240, 75)).toBe(18180);
    expect(deliverableMinutes(101, 75)).toBe(76); // 75.75
  });
});

const cap = (over: Partial<CapacitySql>): CapacitySql => ({
  member_id: "m1",
  member_name: "One",
  weekly_capacity_minutes: 2400,
  archived_on: null,
  period_start: "2026-10-05",
  logged_minutes: 0,
  billable_minutes: 0,
  time_off_minutes: 0,
  entry_count: 0,
  ...over,
});

describe("buildCapacity", () => {
  it("sums people into workspace totals", () => {
    const out = buildCapacity(
      [
        cap({ logged_minutes: 1200, billable_minutes: 900, time_off_minutes: 480, entry_count: 4 }),
        cap({ member_id: "m2", member_name: "Two", weekly_capacity_minutes: 1200, logged_minutes: 600, billable_minutes: 600, entry_count: 2 }),
      ],
      { from: "2026-10-05", to: "2026-10-11", period: "week", today: "2026-10-14" },
    );
    expect(out.people.map((p) => [p.name, p.total.availableMinutes, p.total.utilization])).toEqual([
      ["One", 1920, 900 / 1920],
      ["Two", 1200, 0.5],
    ]);
    expect(out.totals.total).toMatchObject({
      baseMinutes: 3600,
      timeOffMinutes: 480,
      availableMinutes: 3120,
      loggedMinutes: 1800,
      billableMinutes: 1500,
    });
    expect(out.totals.total.filters.timeOff).toEqual({
      from: "2026-10-05",
      to: "2026-10-11",
      memberIds: ["m1", "m2"],
      projectTypes: ["time_off"],
    });
  });
});

describe("buildMissingTime", () => {
  it("lists weekdays up to today with no entries", () => {
    const days = ["2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16", "2026-10-17", "2026-10-18"];
    const rows = days.map((d, i) =>
      cap({ period_start: d, entry_count: i === 0 ? 1 : 0, logged_minutes: i === 0 ? 300 : 0, time_off_minutes: 0 }),
    );
    expect(buildMissingTime(rows, "2026-10-12", "2026-10-14")).toEqual([
      {
        memberId: "m1",
        name: "One",
        weeklyCapacityMinutes: 2400,
        tracksTime: true,
        loggedMinutes: 300,
        timeOffMinutes: 0,
        missingDays: ["2026-10-13", "2026-10-14"],
        filter: { from: "2026-10-12", to: "2026-10-18", memberIds: ["m1"] },
      },
    ]);
  });
});

describe("company holidays in capacity", () => {
  // The week of Monday 2026-11-23; Thanksgiving is Thursday 2026-11-26. Weekly capacity 2400 is
  // 480 a weekday.
  const week = { from: "2026-11-23", to: "2026-11-29" };
  const thanksgiving = { holidays: ["2026-11-26"], timeOffOnHolidays: new Map() };

  it("takes a holiday on a working day out of available, and time off on it only once", () => {
    expect(personCapacity(2400, week, null, 0, "m1", thanksgiving)).toEqual({ base: 2400, holiday: 480, available: 1920 });
    // 480 time off on Friday: 2400 - 480 - 480.
    expect(personCapacity(2400, week, null, 480, "m1", thanksgiving)).toEqual({ base: 2400, holiday: 480, available: 1440 });
    // The same 480 logged on the holiday itself: 2400 - 480, not 2400 - 960.
    const onHoliday = { holidays: ["2026-11-26"], timeOffOnHolidays: new Map([["m1", new Map([["2026-11-26", 480]])]]) };
    expect(personCapacity(2400, week, null, 480, "m1", onHoliday)).toEqual({ base: 2400, holiday: 480, available: 1920 });
    // A holiday on a Saturday changes nothing; one after an archive date neither.
    expect(personCapacity(2400, week, null, 0, "m1", { ...thanksgiving, holidays: ["2026-11-28"] }).available).toBe(2400);
    expect(personCapacity(2400, week, "2026-11-25", 0, "m1", thanksgiving)).toEqual({ base: 960, holiday: 0, available: 960 });
  });

  it("lowers available and raises utilization in the Capacity report", () => {
    const rows = [cap({ period_start: "2026-11-23", logged_minutes: 1920, billable_minutes: 1200, entry_count: 4 })];
    const range = { from: "2026-11-23", to: "2026-11-29", period: "week" as const, today: "2026-12-01" };
    expect(buildCapacity(rows, range).totals.total).toMatchObject({ baseMinutes: 2400, holidayMinutes: 0, availableMinutes: 2400, utilization: 0.5 });
    // 1200 / 1920
    expect(buildCapacity(rows, range, thanksgiving).totals.total).toMatchObject({ baseMinutes: 2400, holidayMinutes: 480, availableMinutes: 1920, utilization: 0.625 });
  });

  it("does not count a holiday as a missing day", () => {
    const days = ["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29"];
    const rows = days.map((d, i) => cap({ period_start: d, entry_count: i < 3 ? 1 : 0, logged_minutes: i < 3 ? 480 : 0 }));
    expect(buildMissingTime(rows, "2026-11-23", "2026-11-27")[0].missingDays).toEqual(["2026-11-26", "2026-11-27"]);
    expect(buildMissingTime(rows, "2026-11-23", "2026-11-27", ["2026-11-26"])[0].missingDays).toEqual(["2026-11-27"]);
  });
});

describe("tracks time", () => {
  // One tracks time: 40 h a week, 1,200 billable. The owner does not: 40 h a week, 300 logged and billable.
  const rows = [
    cap({ logged_minutes: 1200, billable_minutes: 1200, entry_count: 3 }),
    cap({ member_id: "owner", member_name: "Owner", logged_minutes: 300, billable_minutes: 300, entry_count: 1 }),
  ];
  const range = { from: "2026-10-05", to: "2026-10-11", period: "week" as const, today: "2026-10-14" };
  const off = { holidays: [], timeOffOnHolidays: new Map(), notTracking: new Set(["owner"]) };

  it("leaves a person who does not track time out of capacity and utilization, not out of hours", () => {
    // Both count: available 4,800, utilization (1,200 + 300) / 4,800 = 0.3125.
    expect(buildCapacity(rows, range).totals.total).toMatchObject({ availableMinutes: 4800, loggedMinutes: 1500, utilization: 0.3125 });
    // Owner off: available 2,400, logged and billable still 1,500, utilization 1,200 / 2,400 = 0.5.
    const out = buildCapacity(rows, range, off);
    expect(out.totals.total).toMatchObject({ baseMinutes: 2400, availableMinutes: 2400, loggedMinutes: 1500, billableMinutes: 1500, utilization: 0.5 });
    const owner = out.people.find((p) => p.memberId === "owner")!;
    expect(owner).toMatchObject({ tracksTime: false, total: { availableMinutes: 0, loggedMinutes: 300, utilization: null } });
  });

  it("never lists missing days for a person who does not track time", () => {
    const days = ["2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16", "2026-10-17", "2026-10-18"];
    const week = days.map((d) => cap({ member_id: "owner", member_name: "Owner", period_start: d }));
    expect(buildMissingTime(week, "2026-10-12", "2026-10-14")[0]).toMatchObject({ tracksTime: true, missingDays: days.slice(0, 3) });
    expect(buildMissingTime(week, "2026-10-12", "2026-10-14", [], new Set(["owner"]))[0]).toMatchObject({
      tracksTime: false,
      weeklyCapacityMinutes: 0,
      missingDays: [],
    });
  });
});
