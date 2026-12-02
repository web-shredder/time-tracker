// The budget fields of a fixed-fee or hourly project from typed text. Not a server action module,
// so the project actions, Edit budget and the Set budgets table share one parser.

import { parseOptionalHours, parseOptionalMoney } from "@/domain/money";
import { fail, isDate } from "./act";

type ProjectType = "retainer" | "fixed_fee" | "hourly" | "internal" | "time_off";

/**
 * The budget fields of a fixed-fee or hourly project from typed text: the total fee or cap, the
 * hours budget with its source, and the dates. Shared by the project form, Edit budget and the
 * Set budgets table.
 */
export type BudgetFields = { budgetMinutes: number | null; budgetSource: "set" | "estimated" | null; budgetCents: number | null; startsOn: string | null; endsOn: string | null };

export function readBudgetFields(
  input: { fee?: string; budgetHours?: string; budgetSource?: string; startsOn?: string; endsOn?: string },
  type: ProjectType,
): { ok: true; value: BudgetFields } | { ok: false; error: string } {
  const feeWord = type === "hourly" ? "Cap" : "Total fee";
  const fee = parseOptionalMoney(String(input.fee ?? ""));
  if (!fee.ok) return fail(`${feeWord}: ${fee.error}.`);
  const hours = parseOptionalHours(String(input.budgetHours ?? ""));
  if (!hours.ok) return fail(`Hours budget: ${hours.error}.`);
  if (input.budgetSource !== undefined && input.budgetSource !== "set" && input.budgetSource !== "estimated") return fail("Choose whether the hours budget is set or estimated.");
  let startsOn: string | null = null;
  let endsOn: string | null = null;
  if (input.startsOn) {
    if (!isDate(input.startsOn)) return fail("Enter a start date like 2026-11-01.");
    startsOn = input.startsOn;
  }
  if (input.endsOn) {
    if (!isDate(input.endsOn)) return fail("Enter an end date like 2026-12-31.");
    endsOn = input.endsOn;
  }
  if (startsOn && endsOn && endsOn < startsOn) return fail("The end date is before the start date.");
  return {
    ok: true,
    value: {
      budgetMinutes: hours.value,
      budgetSource: hours.value === null ? null : input.budgetSource === "estimated" ? "estimated" : "set",
      budgetCents: fee.value,
      startsOn,
      endsOn,
    },
  };
}
