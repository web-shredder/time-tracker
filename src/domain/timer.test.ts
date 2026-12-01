import { describe, expect, it } from "vitest";
import { elapsedClock, timerEntry } from "./timer";
import { zonedToUtc } from "./zoned";

const CHI = "America/Chicago";
const at = (date: string, minutes: number, seconds = 0) => new Date(Date.parse(zonedToUtc(date, minutes, CHI)) + seconds * 1000);

describe("timerEntry", () => {
  it("09:00 to 10:20 in Chicago gives that date and 80 minutes, timed from 09:00", () => {
    expect(timerEntry(at("2026-12-01", 540), at("2026-12-01", 620), CHI)).toEqual({
      entryDate: "2026-12-01",
      minutes: 80,
      start: 540,
    });
  });

  it("gives 1 minute for a run under one minute", () => {
    expect(timerEntry(at("2026-12-01", 540), at("2026-12-01", 540, 20), CHI)).toMatchObject({ entryDate: "2026-12-01", minutes: 1 });
  });

  it("rounds to the nearest minute", () => {
    expect(timerEntry(at("2026-12-01", 540, 10), at("2026-12-01", 560, 50), CHI)).toMatchObject({ minutes: 21, start: 540 });
    expect(timerEntry(at("2026-12-01", 540), at("2026-12-01", 560, 29), CHI)).toMatchObject({ minutes: 20 });
  });

  it("23:30 to 01:10 the next day gives the start date and 100 minutes, without a start time", () => {
    expect(timerEntry(at("2026-12-01", 1410), at("2026-12-02", 70), CHI)).toEqual({
      entryDate: "2026-12-01",
      minutes: 100,
      start: null,
    });
  });

  it("a 30-hour run gives the start date and 1440 minutes", () => {
    expect(timerEntry(at("2026-12-01", 540), at("2026-12-02", 900), CHI)).toMatchObject({ entryDate: "2026-12-01", minutes: 1440 });
  });

  it("a stop before the start (clock skew) gives 1 minute", () => {
    expect(timerEntry(at("2026-12-01", 540), at("2026-12-01", 539), CHI)).toMatchObject({ minutes: 1 });
  });
});

describe("elapsedClock", () => {
  it("writes minutes and seconds under an hour, and hours after", () => {
    expect(elapsedClock(0)).toBe("0:00");
    expect(elapsedClock(59_999)).toBe("0:59");
    expect(elapsedClock(61_000)).toBe("1:01");
    expect(elapsedClock(3_600_000)).toBe("1:00:00");
    expect(elapsedClock(3_600_000 * 26 + 5 * 60_000 + 7_000)).toBe("26:05:07");
  });

  it("never shows a negative time", () => {
    expect(elapsedClock(-5000)).toBe("0:00");
  });
});
