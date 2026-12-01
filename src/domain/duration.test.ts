import { describe, expect, it } from "vitest";
import { DAY_MINUTES, LONG_ENTRY_MAX_MINUTES, formatDuration, isLongEntry, maxMinutesFor, parseDuration } from "./duration";

const ERR = "Enter hours, like 1.5 or 1:30";

describe("parseDuration", () => {
  it.each([
    ["1.5", 90],
    ["1:30", 90],
    [".25", 15],
    ["45m", 45],
    ["2h", 120],
    ["2h 15m", 135],
    ["2h15m", 135],
    ["2", 120],
    ["0:45", 45],
    ["  1.5  ", 90],
    ["2H 15M", 135],
    ["24", 1440],
    ["24:00", 1440],
    ["0.01", 1],
  ])("accepts %j as %i minutes", (input, minutes) => {
    expect(parseDuration(input)).toEqual({ ok: true, minutes });
  });

  it("rounds to the nearest minute", () => {
    expect(parseDuration("1.337")).toEqual({ ok: true, minutes: 80 });
  });

  it.each(["90", "25", "1:75", "-1", "", "   ", "abc", "0", "0m", "0:00", "24:01", "1441m", "0.001"])(
    "refuses %j",
    (input) => {
      expect(parseDuration(input)).toEqual({ ok: false, error: ERR });
    },
  );
});

describe("entries over 24 hours", () => {
  it("accepts up to one week when the entry being edited is already over a day", () => {
    const max = maxMinutesFor(1800);
    expect(max).toBe(LONG_ENTRY_MAX_MINUTES);
    expect(parseDuration("30:00", max)).toEqual({ ok: true, minutes: 1800 });
    expect(parseDuration("168", max)).toEqual({ ok: true, minutes: 10080 });
    expect(parseDuration("168:01", max)).toEqual({ ok: false, error: "Enter a duration up to 168:00" });
  });

  it("keeps the 24 hour cap for new entries and entries up to a day", () => {
    expect(maxMinutesFor(null)).toBe(DAY_MINUTES);
    expect(maxMinutesFor(1440)).toBe(DAY_MINUTES);
    expect(parseDuration("30:00", maxMinutesFor(90))).toEqual({ ok: false, error: ERR });
  });

  it("names an entry over 1440 minutes as long", () => {
    expect(isLongEntry(1440)).toBe(false);
    expect(isLongEntry(1441)).toBe(true);
  });
});

describe("formatDuration", () => {
  it.each([
    [90, "1:30"],
    [5, "0:05"],
    [1440, "24:00"],
    [0, "0:00"],
    [600, "10:00"],
  ])("formats %i as %s", (minutes, text) => {
    expect(formatDuration(minutes)).toBe(text);
  });
});
