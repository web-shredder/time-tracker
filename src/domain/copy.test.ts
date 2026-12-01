import { describe, expect, it } from "vitest";
import { mapCopyDates, monthOf, planCopy, type CopySource } from "./copy";

const src = (entryDate: string, minutes = 60): CopySource => ({
  entryDate,
  projectId: "p",
  taskId: "t",
  minutes,
  note: "n",
  start: null,
  end: null,
});

describe("mapCopyDates", () => {
  it("pairs dates by position", () => {
    const map = mapCopyDates(["2026-11-23", "2026-11-24"], ["2026-11-30", "2026-12-01"]);
    expect(map.get("2026-11-24")).toBe("2026-12-01");
  });

  it("refuses lists of different lengths", () => {
    expect(() => mapCopyDates(["2026-11-23"], [])).toThrow();
  });
});

describe("planCopy", () => {
  it("moves each entry to the matching target date and keeps its fields", () => {
    const plan = planCopy([src("2026-11-23", 90)], ["2026-11-23"], ["2026-11-30"], []);
    expect(plan.rows).toEqual([{ ...src("2026-11-30", 90) }]);
    expect(plan.skipped).toBe(0);
  });

  it("skips entries whose target date is in a closed month and counts them", () => {
    const from = ["2026-11-23", "2026-11-24", "2026-11-25"];
    const to = ["2026-11-30", "2026-12-01", "2026-12-02"];
    const plan = planCopy([src(from[0]), src(from[1]), src(from[1]), src(from[2])], from, to, ["2026-12-01"]);
    expect(plan.rows.map((r) => r.entryDate)).toEqual(["2026-11-30"]);
    expect(plan.skipped).toBe(3);
  });

  it("ignores entries on dates outside the source list", () => {
    const plan = planCopy([src("2026-11-20")], ["2026-11-23"], ["2026-11-30"], []);
    expect(plan.rows).toEqual([]);
    expect(plan.skipped).toBe(0);
  });

  it("names the month of a date", () => {
    expect(monthOf("2026-12-31")).toBe("2026-12-01");
  });
});
