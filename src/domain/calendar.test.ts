import { describe, expect, it } from "vitest";
import { capacityOn, previousWorkday, weekCapacity } from "./calendar";

describe("weekCapacity", () => {
  it("orders capacity from Monday when the week starts on Monday", () => {
    expect(weekCapacity("2026-12-02", 1, 2400)).toEqual([480, 480, 480, 480, 480, 0, 0]);
  });

  it("orders capacity from Sunday when the week starts on Sunday", () => {
    expect(weekCapacity("2026-12-02", 0, 2400)).toEqual([0, 480, 480, 480, 480, 480, 0]);
  });

  it("puts the remainder on Monday", () => {
    expect(capacityOn("2026-11-30", 2402)).toBe(482);
  });
});

describe("previousWorkday", () => {
  it("goes from Monday back to Friday", () => {
    expect(previousWorkday("2026-11-30", 2400)).toBe("2026-11-27");
  });

  it("goes from Wednesday to Tuesday", () => {
    expect(previousWorkday("2026-12-02", 2400)).toBe("2026-12-01");
  });
});
