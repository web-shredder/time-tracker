import { describe, expect, it } from "vitest";
import { noDecisionSentence } from "./ForecastReport";

describe("Forecast summary with nothing to decide", () => {
  it("speaks for everyone to an owner or admin, and for the manager alone to a manager", () => {
    expect(noDecisionSentence(true)).toBe("No person is over their available hours and no retainer is expected past its remaining hours.");
    expect(noDecisionSentence(false)).toBe("You are not over your available hours and no retainer you manage is expected past its remaining hours.");
  });
});
