import { describe, expect, it } from "vitest";
import { longDate, relativeDay } from "./relative";

describe("relativeDay", () => {
  const today = "2026-11-30";
  it("writes recent days, weeks, months and years", () => {
    expect(relativeDay("2026-11-30", today)).toBe("Today");
    expect(relativeDay("2026-11-29", today)).toBe("Yesterday");
    expect(relativeDay("2026-11-27", today)).toBe("3 days ago");
    expect(relativeDay("2026-11-09", today)).toBe("3 weeks ago");
    expect(relativeDay("2026-06-30", today)).toBe("5 months ago");
    expect(relativeDay("2023-11-01", today)).toBe("3 years ago");
    expect(relativeDay("2026-12-03", today)).toBe("In 3 days");
  });
  it("writes the exact date in words", () => {
    expect(longDate("2026-11-30")).toBe("Monday, November 30, 2026");
  });
});
