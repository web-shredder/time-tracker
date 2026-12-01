import { describe, expect, it } from "vitest";
import { typeChangeError } from "./type-change";

describe("typeChangeError", () => {
  it("lets an owner or admin move a project between retainer, fixed fee and hourly", () => {
    expect(typeChangeError("owner", "hourly", "retainer")).toBeNull();
    expect(typeChangeError("admin", "retainer", "fixed_fee")).toBeNull();
    expect(typeChangeError("admin", "fixed_fee", "fixed_fee")).toBeNull();
  });

  it("refuses managers and members", () => {
    expect(typeChangeError("manager", "hourly", "retainer")).toBe("Only an owner or admin can change a project's type.");
    expect(typeChangeError("member", "hourly", "retainer")).toBe("Only an owner or admin can change a project's type.");
  });

  it("keeps internal and time off projects as they are", () => {
    expect(typeChangeError("owner", "internal", "hourly")).toMatch(/Internal and time off projects keep theirs/);
    expect(typeChangeError("owner", "hourly", "time_off")).toBe("Choose retainer, fixed fee or hourly.");
  });
});
