import { describe, expect, it } from "vitest";
import {
  addMonths,
  capacityBetween,
  dayCount,
  monthDiff,
  monthEndOf,
  monthOf,
  monthsBetween,
  weekStartOf,
  weekdaysBetween,
} from "./dates";

describe("report dates", () => {
  it("moves between months", () => {
    expect(monthOf("2026-10-14")).toBe("2026-10-01");
    expect(addMonths("2026-11-01", 2)).toBe("2027-01-01");
    expect(addMonths("2026-01-15", -1)).toBe("2025-12-01");
    expect(addMonths("2026-10-01", -36)).toBe("2023-10-01");
    expect(monthEndOf("2026-02-10")).toBe("2026-02-28");
    expect(monthEndOf("2028-02-01")).toBe("2028-02-29");
    expect(monthDiff("2026-08-01", "2026-10-31")).toBe(2);
    expect(monthDiff("2025-11-01", "2026-01-01")).toBe(2);
    expect(monthsBetween("2026-08-15", "2026-10-01")).toEqual(["2026-08-01", "2026-09-01", "2026-10-01"]);
  });

  it("counts days and weekdays, both ends included", () => {
    expect(dayCount("2026-10-01", "2026-10-31")).toBe(31);
    expect(dayCount("2026-10-02", "2026-10-01")).toBe(0);
    // October 2026 starts on a Thursday: 1-2, 5-9, 12-14 are 10 weekdays.
    expect(weekdaysBetween("2026-10-01", "2026-10-14")).toBe(10);
    expect(weekdaysBetween("2026-10-01", "2026-10-31")).toBe(22);
    expect(weekdaysBetween("2026-08-01", "2026-08-31")).toBe(21);
    expect(weekdaysBetween("2026-10-03", "2026-10-04")).toBe(0);
  });

  it("finds the start of a week", () => {
    expect(weekStartOf("2026-10-14", 1)).toBe("2026-10-12");
    expect(weekStartOf("2026-10-14", 0)).toBe("2026-10-11");
    expect(weekStartOf("2026-10-11", 1)).toBe("2026-10-05");
  });

  it("spreads weekly capacity over Monday to Friday", () => {
    // 2401 a week is 481 on Monday and 480 on the other weekdays.
    expect(capacityBetween(2401, "2026-10-05", "2026-10-11")).toBe(2401);
    expect(capacityBetween(2401, "2026-10-05", "2026-10-05")).toBe(481);
    expect(capacityBetween(2401, "2026-10-06", "2026-10-09")).toBe(1920);
    expect(capacityBetween(2400, "2026-10-01", "2026-10-31")).toBe(22 * 480);
    expect(capacityBetween(2400, "2026-10-10", "2026-10-11")).toBe(0);
    expect(capacityBetween(2400, "2026-10-12", "2026-10-11")).toBe(0);
  });
});
