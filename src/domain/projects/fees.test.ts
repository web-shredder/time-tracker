import { describe, expect, it } from "vitest";
import { canSeeProjectFees } from "./fees";

describe("canSeeProjectFees", () => {
  it("lets owners and admins see every project's fees", () => {
    expect(canSeeProjectFees("owner", false)).toBe(true);
    expect(canSeeProjectFees("admin", false)).toBe(true);
  });

  it("lets a manager see the projects they manage only", () => {
    expect(canSeeProjectFees("manager", true)).toBe(true);
    expect(canSeeProjectFees("manager", false)).toBe(false);
  });

  it("never lets the member role see fees, even with the manager flag", () => {
    expect(canSeeProjectFees("member", true)).toBe(false);
    expect(canSeeProjectFees("member", false)).toBe(false);
  });
});
