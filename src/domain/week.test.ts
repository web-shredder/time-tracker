import { describe, expect, it } from "vitest";
import { dailyCapacity, todayIn, weekOf } from "./week";

describe("weekOf", () => {
  it("starts on Monday when weekStartsOn is 1", () => {
    const week = weekOf("2026-11-30", 1);
    expect(week).toHaveLength(7);
    expect(week[0]).toBe("2026-11-30");
    expect(week[6]).toBe("2026-12-06");
  });

  it("starts on Sunday when weekStartsOn is 0", () => {
    const week = weekOf("2026-11-30", 0);
    expect(week[0]).toBe("2026-11-29");
    expect(week[6]).toBe("2026-12-05");
  });

  it("gives the same week for any day inside it", () => {
    expect(weekOf("2026-12-06", 1)).toEqual(weekOf("2026-11-30", 1));
    expect(weekOf("2026-12-05", 0)).toEqual(weekOf("2026-11-29", 0));
  });

  it("crosses a year boundary", () => {
    expect(weekOf("2027-01-01", 1)).toEqual([
      "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31",
      "2027-01-01", "2027-01-02", "2027-01-03",
    ]);
  });

  it("crosses the March daylight-saving change", () => {
    // US clocks change on 2026-03-08.
    expect(weekOf("2026-03-08", 0)).toEqual([
      "2026-03-08", "2026-03-09", "2026-03-10", "2026-03-11",
      "2026-03-12", "2026-03-13", "2026-03-14",
    ]);
    expect(weekOf("2026-03-09", 1)[0]).toBe("2026-03-09");
    expect(weekOf("2026-03-08", 1)).toEqual([
      "2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05",
      "2026-03-06", "2026-03-07", "2026-03-08",
    ]);
  });
});

describe("todayIn", () => {
  it("uses the date in the given time zone", () => {
    expect(todayIn("America/Chicago", new Date("2026-12-01T05:30:00Z"))).toBe("2026-11-30");
    expect(todayIn("UTC", new Date("2026-12-01T05:30:00Z"))).toBe("2026-12-01");
  });
});

describe("dailyCapacity", () => {
  it("splits weekly minutes over Monday to Friday", () => {
    expect(dailyCapacity(2400)).toEqual([480, 480, 480, 480, 480, 0, 0]);
  });

  it("puts the remainder on Monday", () => {
    const c = dailyCapacity(2402);
    expect(c).toEqual([482, 480, 480, 480, 480, 0, 0]);
    expect(c.reduce((a, b) => a + b, 0)).toBe(2402);
  });
});
