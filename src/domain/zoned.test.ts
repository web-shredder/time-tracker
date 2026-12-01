import { describe, expect, it } from "vitest";
import { addDays, isIsoDate, utcToZoned, zonedToUtc } from "./zoned";

const CHI = "America/Chicago";

describe("zonedToUtc and utcToZoned", () => {
  it("converts a Chicago wall time in winter (UTC-6)", () => {
    expect(zonedToUtc("2026-12-01", 9 * 60, CHI)).toBe("2026-12-01T15:00:00.000Z");
    expect(utcToZoned("2026-12-01T15:00:00.000Z", CHI)).toEqual({ date: "2026-12-01", minutes: 540 });
  });

  it("converts a Chicago wall time in summer (UTC-5)", () => {
    expect(zonedToUtc("2026-07-01", 9 * 60, CHI)).toBe("2026-07-01T14:00:00.000Z");
  });

  it("maps midnight at the end of a day to the next date", () => {
    expect(utcToZoned(zonedToUtc("2026-12-01", 1440, CHI), CHI)).toEqual({ date: "2026-12-02", minutes: 0 });
  });

  it("round-trips across the spring daylight change", () => {
    for (const minutes of [60, 180, 600]) {
      expect(utcToZoned(zonedToUtc("2026-03-08", minutes, CHI), CHI)).toEqual({ date: "2026-03-08", minutes });
    }
  });
});

describe("addDays and isIsoDate", () => {
  it("crosses month and year ends", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("refuses dates that do not exist", () => {
    expect(isIsoDate("2026-02-30")).toBe(false);
    expect(isIsoDate("2026-2-3")).toBe(false);
    expect(isIsoDate("2026-11-30")).toBe(true);
  });
});
