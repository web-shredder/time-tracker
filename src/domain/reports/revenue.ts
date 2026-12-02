// The revenue rule: the fee of one project in one month, used everywhere the reports count fees
// (Retainers, Efficiency, Agency health, Client health, Compare groups, the Projects and Clients
// lists, and the assistant through the same loaders).
//
//   0. with the Invoices module on, the invoiced amount: the lines of sent invoices (open, paid
//      or written off) for the project and month, less each invoice's discount share;
//   1. a billed amount (public.project_billings) for the project and month, when one exists;
//   2. otherwise, for a retainer, the monthly fee of the terms that apply to the month;
//   3. otherwise, for an hourly project, the billable amount: minutes x billable rate, plus the
//      billable amount of the month's AI usage (cost plus the workspace's markup; usage.ts);
//   4. otherwise no fee: a fixed-fee project without a billed amount adds nothing.
//
// Amounts are whole cents. An hourly month's billable amount is rounded to cents per project and
// month, so a total is always the sum of the amounts it is made of.
//
// The database keeps the same rule (app.project_month_fee, migration 0053) and writes the
// invoiced amount into project_billings.amount_cents, so a reader of amount_cents gets step 0 and
// step 1 together; readers that know both pass invoicedCents and billedCents (the typed amount).

import type { ProjectType } from "./filter";
import { centsFromCentMinutes, int } from "./numbers";

/** Where a fee came from: sent invoices, a billed amount, a retainer's standing fee, hours at rate, or none. */
export type FeeSource = "invoiced" | "billed" | "standing" | "rate" | "none";

export type MonthFee = { cents: number | null; source: FeeSource };

/**
 * The fee of one project month.
 *   billedCents         the billed amount, or null when the month has none
 *   standingFeeCents    a retainer's monthly fee from its terms (null: no fee entered)
 *   billableCentMinutes an hourly project's minutes x billable rate (null: not visible)
 */
export function projectMonthFee(input: {
  type: ProjectType;
  /** The invoiced amount of the month (Invoices on and a sent invoice exists), else null. */
  invoicedCents?: number | null;
  billedCents: number | null;
  standingFeeCents?: number | null;
  billableCentMinutes?: number | null;
  /** An hourly month's AI usage billable amount in cents (null: none or not visible). */
  usageBillableCents?: number | null;
}): MonthFee {
  if (input.invoicedCents !== undefined && input.invoicedCents !== null) return { cents: input.invoicedCents, source: "invoiced" };
  if (input.billedCents !== null) return { cents: input.billedCents, source: "billed" };
  if (input.type === "retainer") {
    const fee = input.standingFeeCents ?? null;
    return fee === null ? { cents: null, source: "none" } : { cents: fee, source: "standing" };
  }
  if (input.type === "hourly") {
    const cm = input.billableCentMinutes ?? null;
    const ai = input.usageBillableCents ?? null;
    if (cm === null && ai === null) return { cents: null, source: "none" };
    return { cents: (cm === null ? 0 : centsFromCentMinutes(cm)) + (ai === null ? 0 : Math.round(ai)), source: "rate" };
  }
  return { cents: null, source: "none" };
}

/** A row of public.project_billings as the loaders read it, with its project's type and client. */
export type BillingInfo = {
  projectId: string;
  projectType: ProjectType;
  clientId: string;
  clientName: string;
  /** First day of the month. */
  month: string;
  amountCents: number;
};

/** The key of a project month in a billing lookup. */
export function billingKey(projectId: string, month: string): string {
  return `${projectId}|${month.slice(0, 10)}`;
}

/** Billed cents by project and month. */
export function billingLookup(rows: { projectId: string; month: string; amountCents: number }[]): Map<string, number> {
  return new Map(rows.map((r) => [billingKey(r.projectId, r.month), int(r.amountCents)]));
}

/** One fee line: a non-retainer project month with a fee (billed, or hourly at rate). */
export type FeeLine = {
  projectId: string;
  projectType: ProjectType;
  clientId: string;
  clientName: string;
  month: string;
  cents: number;
  source: FeeSource;
};

type ProjectMonthLike = {
  projectId: string;
  projectType: ProjectType;
  clientId: string;
  clientName: string;
  month: string;
  billableCentMinutes: number | null;
  /** The month's AI usage billable amount in cents, for hourly projects. */
  usageBillableCents?: number | null;
};

/**
 * The fees of hourly and fixed-fee project months: each hourly month at rate unless billed, and
 * each billed month of an hourly or fixed-fee project, also one with no time logged. Retainers
 * are left out: their fees come from their histories (retainerHistories applies the same rule).
 */
export function workFeeLines(projectMonths: ProjectMonthLike[], billings: BillingInfo[]): FeeLine[] {
  const billed = billingLookup(billings);
  const lines: FeeLine[] = [];
  const seen = new Set<string>();
  for (const r of projectMonths) {
    if (r.projectType !== "hourly" && r.projectType !== "fixed_fee") continue;
    const key = billingKey(r.projectId, r.month);
    seen.add(key);
    const fee = projectMonthFee({ type: r.projectType, billedCents: billed.get(key) ?? null, billableCentMinutes: r.billableCentMinutes, usageBillableCents: r.usageBillableCents });
    if (fee.cents === null) continue;
    lines.push({ projectId: r.projectId, projectType: r.projectType, clientId: r.clientId, clientName: r.clientName, month: r.month.slice(0, 10), cents: fee.cents, source: fee.source });
  }
  for (const b of billings) {
    if (b.projectType !== "hourly" && b.projectType !== "fixed_fee") continue;
    if (seen.has(billingKey(b.projectId, b.month))) continue;
    lines.push({ projectId: b.projectId, projectType: b.projectType, clientId: b.clientId, clientName: b.clientName, month: b.month.slice(0, 10), cents: int(b.amountCents), source: "billed" });
  }
  return lines;
}

/** Cents by source, for a "Billed" / "Standing fee" / "At rate" breakdown next to a total. */
export type FeeSources = { billed: number; standing: number; rate: number };

export function addSource(into: FeeSources, fee: MonthFee) {
  if (fee.cents === null) return;
  if (fee.source === "billed" || fee.source === "invoiced") into.billed += fee.cents;
  else if (fee.source === "standing") into.standing += fee.cents;
  else if (fee.source === "rate") into.rate += fee.cents;
}

/**
 * Pasted cells from a spreadsheet column, one amount per line, as cents: currency symbols,
 * thousands separators and spaces are dropped; "(12.50)" and "-12.50" are refused (no negative
 * bills); a blank line is null (leaves the cell as it is). An unreadable line is an error.
 */
export function parsePastedAmounts(text: string): ({ ok: true; cents: number | null } | { ok: false; error: string })[] {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
  return lines.map((raw) => {
    // Only the first cell of a row copied with several columns.
    const cell = raw.split("\t")[0].trim();
    if (cell === "" || cell === "-") return { ok: true, cents: null };
    if (/^\(.*\)$/.test(cell) || cell.startsWith("-")) return { ok: false, error: `"${cell}" is negative. Enter amounts of 0 or more.` };
    const clean = cell.replace(/[$€£¥\s ]|USD|EUR|GBP/gi, "").replace(/,(?=\d{3}(\D|$))/g, "");
    if (!/^\d+(\.\d{1,2})?$/.test(clean)) return { ok: false, error: `"${cell}" is not an amount.` };
    const [whole, frac = ""] = clean.split(".");
    return { ok: true, cents: Number(whole) * 100 + Number(frac.padEnd(2, "0")) };
  });
}
