import { describe, expect, it } from "vitest";
import { describeBudgetChange, type BudgetChangeRow } from "./budget-history";

const row = (over: Partial<BudgetChangeRow>): BudgetChangeRow => ({
  changedAt: "2027-03-03T15:00:00Z",
  changedBy: null,
  budgetMinutes: 4800,
  budgetSource: "set",
  budgetCents: 1_200_000,
  startsOn: "2027-01-04",
  endsOn: "2027-03-31",
  note: "",
  ...over,
});

describe("describeBudgetChange", () => {
  it("says what the first row set", () => {
    expect(describeBudgetChange(null, row({ budgetSource: "estimated" }), "Total fee")).toEqual([
      "Hours budget set to 80 hours, estimated from the fee.",
      "Total fee set to $12,000.",
      "Start date set to January 4, 2027.",
      "End date set to March 31, 2027.",
    ]);
  });

  it("names a raise, a lowered budget, a moved date and a removed cap", () => {
    expect(describeBudgetChange(row({}), row({ budgetMinutes: 6600, endsOn: "2027-04-15" }), "Total fee")).toEqual([
      "Hours budget raised from 80 to 110 hours.",
      "End date moved from March 31, 2027 to April 15, 2027.",
    ]);
    expect(describeBudgetChange(row({}), row({ budgetMinutes: 3000, budgetCents: null }), "Cap")).toEqual([
      "Hours budget lowered from 80 to 50 hours.",
      "Cap of $12,000 removed.",
    ]);
  });

  it("names a confirmed estimate, and nothing when nothing shown changed", () => {
    expect(describeBudgetChange(row({ budgetSource: "estimated" }), row({}), "Total fee")).toEqual(["Hours budget of 80 hours confirmed."]);
    expect(describeBudgetChange(row({}), row({ note: "x" }), "Total fee")).toEqual([]);
  });
});
