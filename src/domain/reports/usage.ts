// AI usage in the reports: usage entries summed per project and month, next to person hours and
// never mixed into them. Requests and tokens are not money and every role that reads the entries
// sees them; cost is an owner's only (public.usage_rows returns null to everyone else, so the sums
// here stay null); billable amounts follow the billable rules (null for a member, and null when
// the workspace bills no AI usage).
//
// The money rule, applied by the report functions that already hold the revenue rule:
//   * AI cost is a cost beside people's cost: margin = fees - people cost - AI cost.
//   * The billable amount of AI usage (cost plus the workspace's markup, on billable tasks) is a fee
//     on hourly projects in a month without a billed amount, the same place hours at rate count
//     (projectMonthFee). On retainers and fixed-fee projects the fee or billed amount already covers
//     the work, so AI usage there is cost only.

import type { ProjectType } from "./filter";

/** One row of public.usage_rows, in the fields the reports use. */
export type UsageRowLike = {
  entryDate: string;
  projectId: string;
  projectType: string;
  clientId: string;
  clientName: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  requests: number;
  costCents: number | null;
  billableCents: number | null;
};

export type UsageMonth = {
  projectId: string;
  projectType: ProjectType;
  clientId: string;
  clientName: string;
  /** First day of the month. */
  month: string;
  requests: number;
  /** Input tokens, cached included. */
  tokensIn: number;
  tokensOut: number;
  /** Null when the caller does not see cost. */
  costCents: number | null;
  /** Null when no row had a billable amount the caller can read. */
  billableCents: number | null;
};

export type UsageTotals = { requests: number; tokensIn: number; tokensOut: number; costCents: number | null; billableCents: number | null };

export const NO_USAGE: UsageTotals = { requests: 0, tokensIn: 0, tokensOut: 0, costCents: null, billableCents: null };

const addNullable = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

/** Sums usage rows per project and month. Cost sums stay null when every row's cost is null. */
export function usageMonths(rows: UsageRowLike[]): UsageMonth[] {
  const out = new Map<string, UsageMonth>();
  for (const r of rows) {
    const month = `${r.entryDate.slice(0, 7)}-01`;
    const key = `${r.projectId}|${month}`;
    let m = out.get(key);
    if (!m) {
      m = {
        projectId: r.projectId,
        projectType: r.projectType as ProjectType,
        clientId: r.clientId,
        clientName: r.clientName,
        month,
        requests: 0,
        tokensIn: 0,
        tokensOut: 0,
        costCents: null,
        billableCents: null,
      };
      out.set(key, m);
    }
    m.requests += r.requests;
    m.tokensIn += r.inputTokens + r.cachedInputTokens;
    m.tokensOut += r.outputTokens;
    m.costCents = addNullable(m.costCents, r.costCents);
    m.billableCents = addNullable(m.billableCents, r.billableCents);
  }
  return [...out.values()];
}

/** Sums usage months (any grouping the caller filtered to). */
export function sumUsage(months: Iterable<Pick<UsageMonth, "requests" | "tokensIn" | "tokensOut" | "costCents" | "billableCents">>, costVisible: boolean): UsageTotals {
  const t: UsageTotals = { requests: 0, tokensIn: 0, tokensOut: 0, costCents: costVisible ? 0 : null, billableCents: null };
  for (const m of months) {
    t.requests += m.requests;
    t.tokensIn += m.tokensIn;
    t.tokensOut += m.tokensOut;
    if (costVisible) t.costCents = (t.costCents ?? 0) + (m.costCents ?? 0);
    t.billableCents = addNullable(t.billableCents, m.billableCents);
  }
  return t;
}

/** Whole cents of an AI amount summed from fractional cents. */
export function aiCents(cents: number | null): number | null {
  return cents === null ? null : Math.round(cents);
}
