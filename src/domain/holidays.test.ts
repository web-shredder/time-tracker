import { describe, expect, it } from "vitest";
import { availableMinutesWithHolidays, holidayMinutes, usFederalHolidays } from "./holidays";

describe("usFederalHolidays", () => {
  it("lists the 2027 holidays on their observed dates, with New Year's Day 2028 observed on December 31", () => {
    expect(usFederalHolidays(2027)).toEqual([
      { date: "2027-01-01", name: "New Year's Day" },
      { date: "2027-01-18", name: "Birthday of Martin Luther King, Jr." },
      { date: "2027-02-15", name: "Washington's Birthday" },
      { date: "2027-05-31", name: "Memorial Day" },
      { date: "2027-06-18", name: "Juneteenth National Independence Day (observed)" },
      { date: "2027-07-05", name: "Independence Day (observed)" },
      { date: "2027-09-06", name: "Labor Day" },
      { date: "2027-10-11", name: "Columbus Day" },
      { date: "2027-11-11", name: "Veterans Day" },
      { date: "2027-11-25", name: "Thanksgiving Day" },
      { date: "2027-12-24", name: "Christmas Day (observed)" },
      { date: "2027-12-31", name: "New Year's Day (observed)" },
    ]);
  });

  it("leaves out a New Year's Day observed in the year before", () => {
    const y2028 = usFederalHolidays(2028);
    expect(y2028.some((h) => h.name.startsWith("New Year's Day"))).toBe(false);
    expect(y2028).toHaveLength(10);
  });

  it("matches the 2026 dates", () => {
    expect(usFederalHolidays(2026).map((h) => h.date)).toEqual([
      "2026-01-01", "2026-01-19", "2026-02-16", "2026-05-25", "2026-06-19", "2026-07-03",
      "2026-09-07", "2026-10-12", "2026-11-11", "2026-11-26", "2026-12-25",
    ]);
  });
});

describe("holidayMinutes", () => {
  const span = { from: "2026-11-01", to: "2026-11-30" };

  it("counts capacity on holidays that fall on working days", () => {
    // Veterans Day (Wednesday) and Thanksgiving (Thursday): 8 hours each at 40 hours a week.
    expect(holidayMinutes(2400, span, null, ["2026-11-11", "2026-11-26"])).toBe(960);
  });

  it("ignores weekends, dates outside the span, repeats and days after archiving", () => {
    expect(holidayMinutes(2400, span, null, ["2026-11-14", "2026-12-25", "2026-11-26", "2026-11-26"])).toBe(480);
    expect(holidayMinutes(2400, span, "2026-11-20", ["2026-11-11", "2026-11-26"])).toBe(480);
  });

  it("uses a part-time person's capacity", () => {
    expect(holidayMinutes(1200, span, null, ["2026-11-26"])).toBe(240);
  });
});

describe("availableMinutesWithHolidays", () => {
  it("subtracts holidays and time off from base capacity", () => {
    expect(availableMinutesWithHolidays(9600, 480, 960)).toBe(8160);
  });

  it("does not subtract time off logged on a holiday twice", () => {
    expect(availableMinutesWithHolidays(9600, 480, 960, 480)).toBe(8640);
    expect(availableMinutesWithHolidays(9600, 2000, 960, 2000)).toBe(7600);
  });

  it("never goes below 0", () => {
    expect(availableMinutesWithHolidays(480, 480, 480)).toBe(0);
  });
});
