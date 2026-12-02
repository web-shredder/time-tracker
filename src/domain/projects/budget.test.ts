import { describe, expect, it } from "vitest";
import { budgetEstimate, estimateBudgetMinutes, estimateRateLabel, impliedRateCents, resolveEstimateRate } from "./budget";

describe("estimateBudgetMinutes", () => {
  it("divides the fee by the rate and rounds to whole hours", () => {
    // $12,000 at $150 an hour is 80 hours.
    expect(estimateBudgetMinutes({ feeCents: 1_200_000, rateCents: 15_000 })).toBe(80 * 60);
    // $10,000 at $150 is 66.67 hours, so 67.
    expect(estimateBudgetMinutes({ feeCents: 1_000_000, rateCents: 15_000 })).toBe(67 * 60);
    // $10,000 at $160 is 62.5 hours, rounded up to 63.
    expect(estimateBudgetMinutes({ feeCents: 1_000_000, rateCents: 16_000 })).toBe(63 * 60);
  });

  it("returns null without a positive fee and rate", () => {
    expect(estimateBudgetMinutes({ feeCents: null, rateCents: 15_000 })).toBeNull();
    expect(estimateBudgetMinutes({ feeCents: 1_000_000, rateCents: null })).toBeNull();
    expect(estimateBudgetMinutes({ feeCents: 0, rateCents: 15_000 })).toBeNull();
    expect(estimateBudgetMinutes({ feeCents: 1_000_000, rateCents: 0 })).toBeNull();
  });
});

describe("impliedRateCents", () => {
  it("is the fee over the hours", () => {
    // $12,000 over 110 hours is $109.0909, so 10909 cents.
    expect(impliedRateCents(1_200_000, 110 * 60)).toBe(10_909);
    expect(impliedRateCents(1_200_000, 80 * 60)).toBe(15_000);
    expect(impliedRateCents(null, 4800)).toBeNull();
    expect(impliedRateCents(1_200_000, 0)).toBeNull();
  });
});

describe("resolveEstimateRate", () => {
  const people = [
    { rateCents: 12_000, minutes: 0 },
    { rateCents: 18_000, minutes: 0 },
  ];

  it("takes the project's own rate first", () => {
    expect(resolveEstimateRate({ projectRateCents: 14_000, people, workspaceRateCents: 10_000 })).toEqual({ rateCents: 14_000, source: "project" });
  });

  it("blends the assigned people's rates equally while 20 hours or fewer are logged", () => {
    expect(resolveEstimateRate({ projectRateCents: null, people, workspaceRateCents: 10_000 })).toEqual({
      rateCents: 15_000,
      source: "people",
      people: 2,
      weightedByTime: false,
    });
    // Exactly 20 hours logged is still equal weights.
    const twenty = [
      { rateCents: 12_000, minutes: 600 },
      { rateCents: 18_000, minutes: 600 },
    ];
    expect(resolveEstimateRate({ projectRateCents: null, people: twenty, workspaceRateCents: null })?.rateCents).toBe(15_000);
  });

  it("weights by logged time once more than 20 hours are logged", () => {
    // 10 hours at $120 and 20 hours at $180: (120 x 10 + 180 x 20) / 30 = $160.
    const r = resolveEstimateRate({
      projectRateCents: null,
      people: [
        { rateCents: 12_000, minutes: 600 },
        { rateCents: 18_000, minutes: 1200 },
      ],
      workspaceRateCents: null,
    });
    expect(r).toEqual({ rateCents: 16_000, source: "people", people: 2, weightedByTime: true });
  });

  it("skips people without a rate, a zero project rate, then falls back to the workspace's standard rate", () => {
    expect(
      resolveEstimateRate({ projectRateCents: 0, people: [{ rateCents: null, minutes: 0 }, { rateCents: 9_000, minutes: 0 }], workspaceRateCents: 10_000 }),
    ).toEqual({ rateCents: 9_000, source: "people", people: 1, weightedByTime: false });
    expect(resolveEstimateRate({ projectRateCents: null, people: [{ rateCents: null, minutes: 0 }], workspaceRateCents: 12_500 })).toEqual({
      rateCents: 12_500,
      source: "workspace",
    });
    expect(resolveEstimateRate({ projectRateCents: null, people: [], workspaceRateCents: null })).toBeNull();
  });
});

describe("budgetEstimate and its label", () => {
  it("pairs the hours with the rate and names the source", () => {
    const rate = resolveEstimateRate({ projectRateCents: 15_000, people: [], workspaceRateCents: null });
    expect(budgetEstimate(1_200_000, rate)).toEqual({ minutes: 4800, rate: { rateCents: 15_000, source: "project" } });
    expect(budgetEstimate(null, rate)).toBeNull();
    expect(budgetEstimate(1_200_000, null)).toBeNull();
    expect(estimateRateLabel({ rateCents: 1, source: "project" })).toBe("project rate");
    expect(estimateRateLabel({ rateCents: 1, source: "workspace" })).toBe("standard rate");
    expect(estimateRateLabel({ rateCents: 1, source: "people", people: 1 })).toBe("the assigned person's rate");
    expect(estimateRateLabel({ rateCents: 1, source: "people", people: 3, weightedByTime: true })).toBe("the assigned people's rates, by hours logged");
  });
});
