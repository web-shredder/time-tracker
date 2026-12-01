// The Retainers report: allotment with rollover, projection, status, rates and margin.

import { NO_USAGE, sumUsage, type UsageMonth, type UsageTotals } from "./usage";
import { addMonths, monthDiff, monthEndOf, weekdaysBetween } from "./dates";
import type { EntryFilter } from "./filter";
import { centsFromCentMinutes, int, intOrNull, perHourCents } from "./numbers";
import { billingKey, projectMonthFee, type FeeSource } from "./revenue";

// ---------------------------------------------------------------------------------------------
// Rollover
// ---------------------------------------------------------------------------------------------

export type RetainerMonthInput = {
  /** First day of the month. */
  month: string;
  /** monthly_minutes of the terms that apply to the month. */
  monthlyMinutes: number;
  /** rollover_months of those terms, 0 to 3. */
  rolloverMonths: number;
  /** Every minute logged to the retainer in the month. */
  usedMinutes: number;
};

export type RetainerAllotment = {
  month: string;
  baseMinutes: number;
  /** Unused minutes carried in from earlier months. */
  carriedInMinutes: number;
  /** baseMinutes + carriedInMinutes. */
  allottedMinutes: number;
  usedMinutes: number;
};

/**
 * Allotment of each month, oldest first. A month with rollover_months = n adds the unused
 * minutes of each of the previous n months. Use draws on the carried minutes first, oldest
 * first, then on the month's own minutes; what is left of the month's own minutes is what it
 * carries forward. A month that runs over leaves nothing to carry and never a negative amount.
 * The months must be sorted; the first one starts with nothing carried in.
 */
export function computeAllotments(months: RetainerMonthInput[]): RetainerAllotment[] {
  const left: { month: string; minutes: number }[] = [];
  return months.map((m) => {
    const carried = left.filter((b) => {
      const age = monthDiff(b.month, m.month);
      return age >= 1 && age <= m.rolloverMonths && b.minutes > 0;
    });
    const carriedIn = carried.reduce((sum, b) => sum + b.minutes, 0);
    let toDraw = m.usedMinutes;
    for (const b of carried) {
      const take = Math.min(b.minutes, toDraw);
      b.minutes -= take;
      toDraw -= take;
    }
    left.push({ month: m.month, minutes: Math.max(0, m.monthlyMinutes - toDraw) });
    return {
      month: m.month,
      baseMinutes: m.monthlyMinutes,
      carriedInMinutes: carriedIn,
      allottedMinutes: m.monthlyMinutes + carriedIn,
      usedMinutes: m.usedMinutes,
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Projection and status
// ---------------------------------------------------------------------------------------------

export type MonthPhase = "past" | "current" | "future";

export type MonthProgress = {
  phase: MonthPhase;
  /** Monday-to-Friday days in the month. */
  workingDays: number;
  /** Working days from the first of the month to today, today included. */
  elapsedWorkingDays: number;
  /** workingDays - elapsedWorkingDays. */
  workingDaysLeft: number;
};

/** Where today falls against the month that starts on month. today is in the workspace zone. */
export function monthProgress(month: string, today: string): MonthProgress {
  const end = monthEndOf(month);
  const workingDays = weekdaysBetween(month, end);
  if (today > end) return { phase: "past", workingDays, elapsedWorkingDays: workingDays, workingDaysLeft: 0 };
  if (today < month) return { phase: "future", workingDays, elapsedWorkingDays: 0, workingDaysLeft: workingDays };
  const elapsed = weekdaysBetween(month, today);
  return { phase: "current", workingDays, elapsedWorkingDays: elapsed, workingDaysLeft: workingDays - elapsed };
}

/**
 * Minutes projected at month end: used / (elapsed working days / working days), rounded.
 * A past month projects its used minutes; a future month has no projection. In the current
 * month before its first working day, the projection is the used minutes.
 */
export function projectedMinutes(usedMinutes: number, progress: MonthProgress): number | null {
  if (progress.phase === "future") return null;
  if (progress.phase === "past" || progress.elapsedWorkingDays === 0) return usedMinutes;
  return Math.round((usedMinutes * progress.workingDays) / progress.elapsedWorkingDays);
}

export type RetainerStatus = "over" | "projected_over" | "under" | "on_track" | "no_hours";
export const STATUS_ORDER: RetainerStatus[] = ["over", "projected_over", "under", "on_track", "no_hours"];

/**
 * no_hours: the month has no hour allotment (terms with 0 monthly hours and nothing carried in,
 * such as an imported retainer with a dollar budget only), so hours cannot be over or under.
 * over: used exceeds allotted. projected_over: the projection exceeds allotted by more than 5%.
 * under: fewer than six working days left and used below half of allotted. Else on_track.
 */
export function retainerStatus(input: {
  usedMinutes: number;
  allottedMinutes: number;
  projectedMinutes: number | null;
  workingDaysLeft: number;
}): RetainerStatus {
  const { usedMinutes, allottedMinutes, projectedMinutes: projected, workingDaysLeft } = input;
  if (allottedMinutes <= 0) return "no_hours";
  if (usedMinutes > allottedMinutes) return "over";
  if (projected !== null && projected * 100 > allottedMinutes * 105) return "projected_over";
  if (workingDaysLeft < 6 && usedMinutes * 2 < allottedMinutes) return "under";
  return "on_track";
}

/** Cost in cent-minutes of the minutes over allotment, priced at the month's average cost rate. */
export function overageCostCentMinutes(overMinutes: number, usedMinutes: number, costCentMinutes: number): number {
  if (overMinutes <= 0 || usedMinutes <= 0) return 0;
  return (overMinutes * costCentMinutes) / usedMinutes;
}

// ---------------------------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------------------------

/** A row of public.report_retainer_months, as PostgREST returns it. */
export type RetainerMonthSql = {
  project_id: string;
  project_name: string;
  client_id: string;
  client_name: string;
  archived_on: string | null;
  month: string;
  terms_from: string;
  monthly_minutes: number;
  monthly_fee_cents: number | null;
  rollover_months: number;
  minutes: number;
  billable_minutes: number;
  cost_cent_minutes: number | null;
};

export type RetainerHistoryMonth = RetainerAllotment & {
  termsFrom: string;
  rolloverMonths: number;
  billableMinutes: number;
  /** The month's fee by the revenue rule: the billed amount, else the standing fee. */
  monthlyFeeCents: number | null;
  /** The monthly fee in the terms, billed or not. */
  standingFeeCents: number | null;
  feeSource: FeeSource;
  /** null for a manager. */
  costCentMinutes: number | null;
};

export type RetainerHistory = {
  projectId: string;
  projectName: string;
  clientId: string;
  clientName: string;
  archivedOn: string | null;
  months: RetainerHistoryMonth[];
};

/**
 * Groups the SQL rows by retainer and computes each month's allotment with rollover. billed
 * (billingLookup in revenue.ts) holds the billed amounts; a month with one takes it as its fee.
 */
export function retainerHistories(rows: RetainerMonthSql[], billed: ReadonlyMap<string, number> = new Map()): RetainerHistory[] {
  const byProject = new Map<string, RetainerMonthSql[]>();
  for (const r of rows) {
    const list = byProject.get(r.project_id) ?? [];
    list.push(r);
    byProject.set(r.project_id, list);
  }
  return [...byProject.values()].map((list) => {
    list.sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0));
    const allotments = computeAllotments(
      list.map((r) => ({
        month: r.month,
        monthlyMinutes: int(r.monthly_minutes),
        rolloverMonths: int(r.rollover_months),
        usedMinutes: int(r.minutes),
      })),
    );
    const first = list[0];
    return {
      projectId: first.project_id,
      projectName: first.project_name,
      clientId: first.client_id,
      clientName: first.client_name,
      archivedOn: first.archived_on,
      months: allotments.map((a, i) => ({
        ...a,
        termsFrom: list[i].terms_from,
        rolloverMonths: int(list[i].rollover_months),
        billableMinutes: int(list[i].billable_minutes),
        ...feeOf(first.project_id, a.month, intOrNull(list[i].monthly_fee_cents), billed),
        costCentMinutes: intOrNull(list[i].cost_cent_minutes),
      })),
    };
  });
}

function feeOf(projectId: string, month: string, standing: number | null, billed: ReadonlyMap<string, number>) {
  const fee = projectMonthFee({ type: "retainer", billedCents: billed.get(billingKey(projectId, month)) ?? null, standingFeeCents: standing });
  return { monthlyFeeCents: fee.cents, standingFeeCents: standing, feeSource: fee.source };
}

/** True when the retainer counts in the month: its terms cover the month and it was not archived before it. */
export function activeInMonth(history: RetainerHistory, month: string): RetainerHistoryMonth | null {
  if (history.archivedOn !== null && history.archivedOn < month) return null;
  return history.months.find((m) => m.month === month) ?? null;
}

export type TrailingMonth = {
  month: string;
  allottedMinutes: number;
  usedMinutes: number;
  /** usedMinutes - allottedMinutes: positive when over, negative when under. */
  differenceMinutes: number;
  result: "over" | "under" | "even";
  filter: EntryFilter;
};

export type RetainerReportRow = {
  projectId: string;
  projectName: string;
  clientId: string;
  clientName: string;
  /** The terms row that applies to the month. */
  termsFrom: string;
  rolloverMonths: number;
  baseMinutes: number;
  carriedInMinutes: number;
  allottedMinutes: number;
  usedMinutes: number;
  billableMinutes: number;
  /** The month's fee: the billed amount, else the standing fee; null when neither is entered. */
  monthlyFeeCents: number | null;
  /** The monthly fee in the terms. */
  standingFeeCents: number | null;
  /** "billed" or "standing" (or "none" without a fee), shown next to the fee. */
  feeSource: FeeSource;
  /** round(sum of minutes x cost rate / 60). Owner only; null for everyone else. */
  costCents: number | null;
  /** null for a future month. */
  projectedMinutes: number | null;
  /** round(fee x 60 / used minutes). null without a fee or without used minutes. */
  effectiveHourlyRateCents: number | null;
  /** fee - people's cost - AI cost. Owner only; null for everyone else or without a fee. */
  marginCents: number | null;
  /** AI usage on the retainer in the month (usage.ts); cost for an owner only. */
  ai: UsageTotals;
  status: RetainerStatus;
  /** The six months before the report month in which the retainer ran with an hour allotment, oldest first. */
  trailing: TrailingMonth[];
  /** The entries behind used (and cost and projection), and behind billable. */
  filters: { used: EntryFilter; billable: EntryFilter };
};

export type RetainersReport = {
  month: string;
  monthEnd: string;
  today: string;
  progress: MonthProgress;
  rows: RetainerReportRow[];
};

/** How many months before the report month the rollover history starts. */
export const ROLLOVER_HISTORY_MONTHS = 36;

function monthFilter(month: string, projectId: string): EntryFilter {
  return { from: month, to: monthEndOf(month), projectIds: [projectId] };
}

export function buildRetainerRow(history: RetainerHistory, month: string, progress: MonthProgress, ai: UsageTotals = NO_USAGE): RetainerReportRow | null {
  const m = activeInMonth(history, month);
  if (!m) return null;
  const projected = projectedMinutes(m.usedMinutes, progress);
  const fee = m.monthlyFeeCents;
  const cost = m.costCentMinutes === null ? null : centsFromCentMinutes(m.costCentMinutes);
  // AI cost is a cost beside people's (usage.ts); it is null for everyone but an owner, and so is margin.
  const aiCost = ai.requests > 0 ? ai.costCents : 0;
  const margin =
    fee === null || m.costCentMinutes === null || aiCost === null ? null : Math.round((fee * 60 - m.costCentMinutes - aiCost * 60) / 60);
  const trailingStart = addMonths(month, -6);
  const trailing = history.months
    // A month with no hour allotment has no over or under to show.
    .filter((t) => t.month >= trailingStart && t.month < month && t.allottedMinutes > 0)
    .map((t) => {
      const diff = t.usedMinutes - t.allottedMinutes;
      return {
        month: t.month,
        allottedMinutes: t.allottedMinutes,
        usedMinutes: t.usedMinutes,
        differenceMinutes: diff,
        result: diff > 0 ? "over" : diff < 0 ? "under" : "even",
        filter: monthFilter(t.month, history.projectId),
      } satisfies TrailingMonth;
    });
  const used = monthFilter(month, history.projectId);
  return {
    projectId: history.projectId,
    projectName: history.projectName,
    clientId: history.clientId,
    clientName: history.clientName,
    termsFrom: m.termsFrom,
    rolloverMonths: m.rolloverMonths,
    baseMinutes: m.baseMinutes,
    carriedInMinutes: m.carriedInMinutes,
    allottedMinutes: m.allottedMinutes,
    usedMinutes: m.usedMinutes,
    billableMinutes: m.billableMinutes,
    monthlyFeeCents: fee,
    standingFeeCents: m.standingFeeCents,
    feeSource: m.feeSource,
    costCents: cost,
    projectedMinutes: projected,
    effectiveHourlyRateCents: fee === null ? null : perHourCents(fee, m.usedMinutes),
    marginCents: margin,
    ai,
    status: retainerStatus({
      usedMinutes: m.usedMinutes,
      allottedMinutes: m.allottedMinutes,
      projectedMinutes: projected,
      workingDaysLeft: progress.workingDaysLeft,
    }),
    trailing,
    filters: { used, billable: { ...used, billable: true } },
  };
}

/** Sort: over, projected over, under, on track, no hours set; then client name, then project name. */
export function sortRetainerRows<T extends { status: RetainerStatus; clientName: string; projectName: string }>(rows: T[]): T[] {
  return [...rows].sort(
    (a, b) =>
      STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) ||
      a.clientName.localeCompare(b.clientName) ||
      a.projectName.localeCompare(b.projectName),
  );
}

/**
 * The Retainers report for the month that starts on month, from the rows of
 * report_retainer_months over at least the ROLLOVER_HISTORY_MONTHS before it.
 */
export function buildRetainersReport(
  rows: RetainerMonthSql[],
  month: string,
  today: string,
  billed: ReadonlyMap<string, number> = new Map(),
  usage: UsageMonth[] = [],
  costVisible = false,
): RetainersReport {
  const progress = monthProgress(month, today);
  const usageOf = (projectId: string) => sumUsage(usage.filter((u) => u.projectId === projectId && u.month === month), costVisible);
  const built = retainerHistories(rows, billed)
    .map((h) => buildRetainerRow(h, month, progress, usageOf(h.projectId)))
    .filter((r): r is RetainerReportRow => r !== null);
  return { month, monthEnd: monthEndOf(month), today, progress, rows: sortRetainerRows(built) };
}

/** The first date of the rollover history for a report on month. */
export function historyStart(month: string): string {
  return addMonths(month, -ROLLOVER_HISTORY_MONTHS);
}
