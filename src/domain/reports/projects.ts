// The Projects report: a fixed-fee or hourly project's hours to date against its hours budget,
// the share of the budget used against the share of the schedule elapsed, a projection at the end
// date, the fee per hour worked, and a status, by the same rules as the Retainers report
// (retainers.ts) where they apply. Pure functions; the sums come from
// public.report_project_budgets (migration 0049).
//
// Working days are Monday to Friday without the workspace's holidays.

import { addDays } from "../zoned";
import type { BudgetEstimate } from "../projects/budget";
import { isWeekday } from "./dates";
import type { EntryFilter } from "./filter";
import { centsFromCentMinutes, int, intOrNull, perHourCents } from "./numbers";
import { overageCostCentMinutes } from "./retainers";
import { projectMonthFee } from "./revenue";
import { NO_USAGE, sumUsage, type UsageMonth, type UsageTotals } from "./usage";

// ---------------------------------------------------------------------------------------------
// Working days and the schedule
// ---------------------------------------------------------------------------------------------

/** Working days from from to to, both included: weekdays that are not holidays. 0 when to is before from. */
export function workingDaysBetween(from: string, to: string, holidays: ReadonlySet<string> = new Set()): number {
  if (to < from) return 0;
  let n = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) if (isWeekday(d) && !holidays.has(d)) n++;
  return n;
}

/**
 * The share of the schedule elapsed on today: working days from start to today (both included)
 * over working days from start to end. 0 before the start, 1 from the end date on. Null without
 * both dates.
 */
export function scheduleShare(start: string | null, end: string | null, today: string, holidays: ReadonlySet<string> = new Set()): number | null {
  if (!start || !end) return null;
  if (today < start) return 0;
  if (today >= end) return 1;
  const total = workingDaysBetween(start, end, holidays);
  if (total === 0) return 0;
  return workingDaysBetween(start, today, holidays) / total;
}

/** Days of recent history the pace is taken from. */
export const PACE_DAYS = 28;
/** Working days a project must have run before the pace of the last four weeks is used. */
export const PACE_MIN_WORKING_DAYS = 20;

export type Projection = {
  minutes: number;
  /** pace: the last four weeks' minutes per working day; run_rate: used minutes over working days so far; ended: the end date has passed. */
  method: "pace" | "run_rate" | "ended";
};

/**
 * Minutes projected at the end date. After the end date, the minutes used. Otherwise the minutes
 * used plus the working days left (tomorrow to the end date) times a daily rate: the minutes of
 * the last 28 days over the working days in them, once the project has run for at least 20
 * working days; before that, the minutes used over the working days elapsed since the start
 * (the run rate). Null without an end date or a start (the start date, else the first entry), or
 * before the start.
 */
export function projectAtEnd(input: {
  usedMinutes: number;
  last28Minutes: number;
  start: string | null;
  end: string | null;
  today: string;
  holidays?: ReadonlySet<string>;
}): Projection | null {
  const { usedMinutes, last28Minutes, start, end, today } = input;
  const holidays = input.holidays ?? new Set<string>();
  if (!end || !start || today < start) return null;
  if (today >= end) return { minutes: usedMinutes, method: "ended" };
  const left = workingDaysBetween(addDays(today, 1), end, holidays);
  const elapsed = workingDaysBetween(start, today, holidays);
  if (elapsed >= PACE_MIN_WORKING_DAYS) {
    const window = workingDaysBetween(addDays(today, -(PACE_DAYS - 1)), today, holidays);
    const perDay = window > 0 ? last28Minutes / window : 0;
    return { minutes: Math.round(usedMinutes + perDay * left), method: "pace" };
  }
  if (elapsed === 0) return { minutes: usedMinutes, method: "run_rate" };
  return { minutes: Math.round(usedMinutes + (usedMinutes / elapsed) * left), method: "run_rate" };
}

// ---------------------------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------------------------

export type ProjectStatus = "over" | "projected_over" | "past_end" | "no_budget" | "on_track" | "not_started";

/** Each status in words, as the screens write it. */
export const PROJECT_STATUS_WORDS: Record<ProjectStatus, string> = {
  over: "Over budget",
  projected_over: "Projected over",
  past_end: "Past end date",
  no_budget: "No hours budget",
  on_track: "On track",
  not_started: "Not started",
};

/** The report's order: the rows that need a decision first. */
export const PROJECT_STATUS_ORDER: ProjectStatus[] = ["over", "projected_over", "past_end", "no_budget", "on_track", "not_started"];

/** Projected over when the projection exceeds the budget by more than this percent. */
export const PROJECTED_OVER_PCT = 5;
/** Projected over when the budget share used leads the schedule share by more than this many points. */
export const AHEAD_OF_SCHEDULE_POINTS = 15;

/**
 * In order:
 *   over            minutes used exceed the hours budget;
 *   past_end        the end date has passed and time was logged after it;
 *   no_budget       no hours budget is set;
 *   not_started     today is before the start date;
 *   projected_over  the projection exceeds the budget by more than 5 percent, or the share of the
 *                   budget used exceeds the share of the schedule elapsed by more than 15 points;
 *   on_track        otherwise.
 */
export function projectStatus(input: {
  usedMinutes: number;
  budgetMinutes: number | null;
  projectedMinutes: number | null;
  scheduleShare: number | null;
  startsOn: string | null;
  endsOn: string | null;
  lastEntryOn: string | null;
  today: string;
}): ProjectStatus {
  const { usedMinutes, budgetMinutes, projectedMinutes, endsOn, lastEntryOn, startsOn, today } = input;
  const budget = budgetMinutes !== null && budgetMinutes > 0 ? budgetMinutes : null;
  if (budget !== null && usedMinutes > budget) return "over";
  if (endsOn !== null && today > endsOn && lastEntryOn !== null && lastEntryOn > endsOn) return "past_end";
  if (budget === null) return "no_budget";
  if (startsOn !== null && today < startsOn) return "not_started";
  if (projectedMinutes !== null && projectedMinutes * 100 > budget * (100 + PROJECTED_OVER_PCT)) return "projected_over";
  // Compared in millionths, so 0.5 - 0.35 is exactly 15 points and not 15.000000000000002.
  if (input.scheduleShare !== null && Math.round((usedMinutes / budget - input.scheduleShare) * 1e6) > AHEAD_OF_SCHEDULE_POINTS * 1e4) return "projected_over";
  return "on_track";
}

// ---------------------------------------------------------------------------------------------
// Fee to date
// ---------------------------------------------------------------------------------------------

/** One month of a project from report_project_budgets' months. */
export type ProjectMonthSql = {
  month: string;
  minutes: number | string;
  billable_minutes: number | string;
  billable_cent_minutes: number | string;
  cost_cent_minutes: number | string | null;
  billed_cents: number | string | null;
};

/**
 * Where the fee behind fee per hour worked comes from:
 *   total_fee  a fixed-fee project's total fee
 *   billed     the billed amounts to date (a fixed-fee project without a total fee, or an hourly
 *              project whose every month with time is billed)
 *   rate       an hourly project's hours at rate (no month billed)
 *   mixed      an hourly project with billed months and months at rate
 *   none       no fee
 */
export type ProjectFeeSource = "total_fee" | "billed" | "rate" | "mixed" | "none";

/**
 * The fee to date. A fixed-fee project: its total fee, else what was billed to date. An hourly
 * project: each month's fee by the revenue rule (the billed amount, else hours at rate plus the
 * AI usage billable amount), summed. usage holds the project's AI usage by month.
 */
export function projectFeeToDate(input: {
  type: "fixed_fee" | "hourly";
  totalFeeCents: number | null;
  months: ProjectMonthSql[];
  usage?: UsageMonth[];
}): { cents: number | null; source: ProjectFeeSource } {
  const billedMonths = input.months.filter((m) => m.billed_cents !== null);
  if (input.type === "fixed_fee") {
    if (input.totalFeeCents !== null) return { cents: input.totalFeeCents, source: "total_fee" };
    if (billedMonths.length === 0) return { cents: null, source: "none" };
    return { cents: billedMonths.reduce((n, m) => n + int(m.billed_cents), 0), source: "billed" };
  }
  const usageOf = (month: string) => (input.usage ?? []).find((u) => u.month.slice(0, 10) === month.slice(0, 10))?.billableCents ?? null;
  let cents = 0;
  let anyFee = false;
  let billed = 0;
  let atRate = 0;
  for (const m of input.months) {
    const fee = projectMonthFee({
      type: "hourly",
      billedCents: intOrNull(m.billed_cents),
      billableCentMinutes: int(m.billable_cent_minutes),
      usageBillableCents: usageOf(m.month),
    });
    if (fee.cents === null) continue;
    anyFee = true;
    cents += fee.cents;
    if (fee.source === "billed") billed++;
    else if (fee.cents > 0) atRate++;
  }
  if (!anyFee || (cents === 0 && billed === 0)) return { cents: null, source: "none" };
  return { cents, source: billed > 0 && atRate > 0 ? "mixed" : billed > 0 ? "billed" : "rate" };
}

// ---------------------------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------------------------

/** A row of public.report_project_budgets as PostgREST returns it. */
export type ProjectBudgetSql = {
  project_id: string;
  project_name: string;
  project_type: "fixed_fee" | "hourly";
  client_id: string;
  client_name: string;
  budget_minutes: number | null;
  budget_minutes_source: "set" | "estimated" | null;
  budget_cents: number | string | null;
  starts_on: string | null;
  ends_on: string | null;
  minutes: number | string;
  billable_minutes: number | string;
  minutes_last_28: number | string;
  first_entry_on: string | null;
  last_entry_on: string | null;
  months: ProjectMonthSql[];
};

export type ProjectReportRow = {
  projectId: string;
  projectName: string;
  type: "fixed_fee" | "hourly";
  clientId: string;
  clientName: string;
  budgetMinutes: number | null;
  budgetSource: "set" | "estimated" | null;
  /** The total fee (fixed fee) or the cap (hourly). */
  feeCents: number | null;
  startsOn: string | null;
  endsOn: string | null;
  usedMinutes: number;
  billableMinutes: number;
  /** usedMinutes / budgetMinutes; null without a budget. */
  budgetShare: number | null;
  /** Share of the working days from the start (the start date, else the first entry) to the end date elapsed. */
  scheduleShare: number | null;
  projection: Projection | null;
  /** budget - used; negative when over; null without a budget. */
  remainingMinutes: number | null;
  status: ProjectStatus;
  /** The fee per hour worked uses this fee (see ProjectFeeSource). */
  feeToDateCents: number | null;
  feeSource: ProjectFeeSource;
  /** round(fee to date x 60 / used minutes). */
  feePerHourCents: number | null;
  /** Owner only; null for everyone else. */
  costCents: number | null;
  /** fee to date - people's cost - AI cost. Owner only. */
  marginCents: number | null;
  /** Minutes over the budget, priced at the project's average cost rate. Owner only; 0 when not over. */
  overCostCents: number | null;
  ai: UsageTotals;
  firstEntryOn: string | null;
  lastEntryOn: string | null;
  /** The suggested hours budget from the fee, when the project has none (filled by the loader). */
  estimate: BudgetEstimate | null;
  /** The entries behind used, from the start (or the first entry) to today. */
  filter: EntryFilter;
};

export type ProjectsReport = { today: string; rows: ProjectReportRow[] };

export function sortProjectRows<T extends { status: ProjectStatus; clientName: string; projectName: string }>(rows: T[]): T[] {
  return [...rows].sort(
    (a, b) =>
      PROJECT_STATUS_ORDER.indexOf(a.status) - PROJECT_STATUS_ORDER.indexOf(b.status) ||
      a.clientName.localeCompare(b.clientName) ||
      a.projectName.localeCompare(b.projectName),
  );
}

/** One report row from one SQL row. usage: the project's AI usage by month; costVisible: the caller is an owner. */
export function buildProjectRow(
  r: ProjectBudgetSql,
  today: string,
  holidays: ReadonlySet<string> = new Set(),
  usage: UsageMonth[] = [],
  costVisible = false,
): ProjectReportRow {
  const used = int(r.minutes);
  const budget = r.budget_minutes === null ? null : int(r.budget_minutes);
  const start = r.starts_on ?? r.first_entry_on;
  const schedule = scheduleShare(start, r.ends_on, today, holidays);
  const projection = projectAtEnd({ usedMinutes: used, last28Minutes: int(r.minutes_last_28), start, end: r.ends_on, today, holidays });
  const totalFee = intOrNull(r.budget_cents);
  const fee = projectFeeToDate({ type: r.project_type, totalFeeCents: r.project_type === "fixed_fee" ? totalFee : null, months: r.months, usage });
  const costCm = r.months.some((m) => m.cost_cent_minutes === null) ? null : r.months.reduce((n, m) => n + int(m.cost_cent_minutes), 0);
  const ai = usage.length ? sumUsage(usage, costVisible) : NO_USAGE;
  const aiCost = ai.requests > 0 ? ai.costCents : 0;
  const margin = fee.cents === null || costCm === null || aiCost === null ? null : Math.round((fee.cents * 60 - costCm - aiCost * 60) / 60);
  const over = budget !== null && used > budget ? used - budget : 0;
  return {
    projectId: r.project_id,
    projectName: r.project_name,
    type: r.project_type,
    clientId: r.client_id,
    clientName: r.client_name,
    budgetMinutes: budget,
    budgetSource: budget === null ? null : (r.budget_minutes_source ?? "set"),
    feeCents: totalFee,
    startsOn: r.starts_on,
    endsOn: r.ends_on,
    usedMinutes: used,
    billableMinutes: int(r.billable_minutes),
    budgetShare: budget !== null && budget > 0 ? used / budget : null,
    scheduleShare: schedule,
    projection,
    remainingMinutes: budget === null ? null : budget - used,
    status: projectStatus({
      usedMinutes: used,
      budgetMinutes: budget,
      projectedMinutes: projection?.minutes ?? null,
      scheduleShare: schedule,
      startsOn: r.starts_on,
      endsOn: r.ends_on,
      lastEntryOn: r.last_entry_on,
      today,
    }),
    feeToDateCents: fee.cents,
    feeSource: fee.source,
    feePerHourCents: fee.cents === null ? null : perHourCents(fee.cents, used),
    costCents: costCm === null ? null : centsFromCentMinutes(costCm),
    marginCents: margin,
    overCostCents: costCm === null ? null : centsFromCentMinutes(overageCostCentMinutes(over, used, costCm)),
    ai,
    firstEntryOn: r.first_entry_on,
    lastEntryOn: r.last_entry_on,
    estimate: null,
    filter: { from: earliest([r.starts_on, r.first_entry_on, today]), to: today, projectIds: [r.project_id] },
  };
}

function earliest(dates: (string | null)[]): string {
  return dates.filter((d): d is string => d !== null).reduce((a, b) => (b < a ? b : a));
}

/** The report from the SQL rows, sorted by status. */
export function buildProjectsReport(
  rows: ProjectBudgetSql[],
  today: string,
  holidays: ReadonlySet<string> = new Set(),
  usage: UsageMonth[] = [],
  costVisible = false,
): ProjectsReport {
  const built = rows.map((r) =>
    buildProjectRow(
      r,
      today,
      holidays,
      usage.filter((u) => u.projectId === r.project_id),
      costVisible,
    ),
  );
  return { today, rows: sortProjectRows(built) };
}
