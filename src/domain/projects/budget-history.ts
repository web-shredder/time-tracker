// The budget change history (project_budget_changes, migration 0049) in words: each row against
// the row before it, such as "Hours budget raised from 80 to 110 hours." Rows hold the values after
// the change; the first row says what was set.

export type BudgetChangeRow = {
  changedAt: string;
  changedBy: string | null;
  budgetMinutes: number | null;
  budgetSource: "set" | "estimated" | null;
  budgetCents: number | null;
  startsOn: string | null;
  endsOn: string | null;
  note: string;
};

function hoursWord(minutes: number): string {
  const h = Math.round((minutes / 60) * 100) / 100;
  return `${h.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${h === 1 ? "hour" : "hours"}`;
}

function dollars(cents: number): string {
  return `$${Math.round(cents / 100).toLocaleString("en-US")}`;
}

export function longDateText(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" });
}

/**
 * The sentences for one change. feeWord is "Total fee" for a fixed-fee project and "Cap" for an
 * hourly one. An empty list means nothing the history shows changed.
 */
export function describeBudgetChange(prev: BudgetChangeRow | null, cur: BudgetChangeRow, feeWord: "Total fee" | "Cap"): string[] {
  const out: string[] = [];
  const p = prev;
  // Hours budget.
  if (!p || p.budgetMinutes !== cur.budgetMinutes) {
    const est = cur.budgetSource === "estimated" ? ", estimated from the fee" : "";
    if (cur.budgetMinutes === null) {
      if (p && p.budgetMinutes !== null) out.push(`Hours budget of ${hoursWord(p.budgetMinutes)} removed.`);
    } else if (!p || p.budgetMinutes === null) out.push(`Hours budget set to ${hoursWord(cur.budgetMinutes)}${est}.`);
    else
      out.push(
        `Hours budget ${cur.budgetMinutes > p.budgetMinutes ? "raised" : "lowered"} from ${hoursWord(p.budgetMinutes).replace(/ hours?$/, "")} to ${hoursWord(cur.budgetMinutes)}${est}.`,
      );
  } else if (p.budgetSource === "estimated" && cur.budgetSource === "set" && cur.budgetMinutes !== null) {
    out.push(`Hours budget of ${hoursWord(cur.budgetMinutes)} confirmed.`);
  }
  // Fee or cap.
  if (!p || p.budgetCents !== cur.budgetCents) {
    if (cur.budgetCents === null) {
      if (p && p.budgetCents !== null) out.push(`${feeWord} of ${dollars(p.budgetCents)} removed.`);
    } else if (!p || p.budgetCents === null) out.push(`${feeWord} set to ${dollars(cur.budgetCents)}.`);
    else out.push(`${feeWord} changed from ${dollars(p.budgetCents)} to ${dollars(cur.budgetCents)}.`);
  }
  // Dates.
  for (const [key, word] of [
    ["startsOn", "Start date"],
    ["endsOn", "End date"],
  ] as const) {
    const before = p ? p[key] : null;
    const after = cur[key];
    if (p && before === after) continue;
    if (after === null) {
      if (before !== null) out.push(`${word} of ${longDateText(before)} removed.`);
    } else if (before === null) out.push(`${word} set to ${longDateText(after)}.`);
    else out.push(`${word} moved from ${longDateText(before)} to ${longDateText(after)}.`);
  }
  return out;
}
