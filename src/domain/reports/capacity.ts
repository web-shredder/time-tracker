// The Capacity report, sold versus deliverable minutes, and missing time for the Team screen.

import { addDays } from "../zoned";
import { capacityOn } from "../calendar";
import { availableMinutesWithHolidays, holidayMinutes } from "../holidays";
import { addMonths, capacityBetween, maxDate, minDate, monthEndOf, monthOf, monthsBetween } from "./dates";
import { WORK_TYPES, type EntryFilter } from "./filter";
import { int, share } from "./numbers";
import { activeInMonth, type RetainerHistory } from "./retainers";

export type CapacityPeriod = "week" | "month";

/** A row of public.report_capacity, as PostgREST returns it. */
export type CapacitySql = {
  member_id: string;
  member_name: string;
  weekly_capacity_minutes: number;
  archived_on: string | null;
  period_start: string;
  logged_minutes: number;
  billable_minutes: number;
  time_off_minutes: number;
  entry_count: number;
};

export type PeriodSpan = {
  /** First day of the week or month. */
  start: string;
  /** First day counted: start, or the range's first day when the period starts before it. */
  from: string;
  /** Last day counted: the period's last day, or the range's last day when it ends after it. */
  to: string;
};

export function periodSpan(start: string, period: CapacityPeriod | "day", rangeFrom: string, rangeTo: string): PeriodSpan {
  const end = period === "day" ? start : period === "week" ? addDays(start, 6) : monthEndOf(start);
  return { start, from: maxDate(start, rangeFrom), to: minDate(end, rangeTo) };
}

/**
 * Base capacity in minutes over the span: weekly capacity spread over Monday to Friday. An
 * archived person's capacity stops the day before the archive date.
 */
export function baseCapacityMinutes(weeklyMinutes: number, span: { from: string; to: string }, archivedOn: string | null): number {
  const to = archivedOn === null ? span.to : minDate(span.to, addDays(archivedOn, -1));
  return capacityBetween(weeklyMinutes, span.from, to);
}

/** Base minus time off, never below 0. */
export function availableMinutes(baseMinutes: number, timeOffMinutes: number): number {
  return Math.max(0, baseMinutes - timeOffMinutes);
}

/**
 * What capacity takes into account besides weekly hours and time off: the workspace's company
 * holidays, and the time off people logged on them (so it is not taken out twice).
 */
export type CapacityAdjustments = {
  /** Company holiday dates, YYYY-MM-DD. Only dates inside a span count. */
  holidays: readonly string[];
  /** Per person, time off minutes logged on each holiday date. */
  timeOffOnHolidays: ReadonlyMap<string, ReadonlyMap<string, number>>;
  /**
   * People whose "Tracks time" setting is off: no capacity, left out of utilization (their
   * billable minutes neither) and of the missing-time list. Their logged hours still count.
   */
  notTracking?: ReadonlySet<string>;
};

export const NO_ADJUSTMENTS: CapacityAdjustments = { holidays: [], timeOffOnHolidays: new Map() };

/** False for a person whose "Tracks time" setting is off. */
export function tracksTime(memberId: string, adj: CapacityAdjustments = NO_ADJUSTMENTS): boolean {
  return !adj.notTracking?.has(memberId);
}

/** Builds timeOffOnHolidays from rows of time off on holiday dates (one row per entry or per day). */
export function timeOffByHoliday(rows: { member_id: string; entry_date: string; minutes: number | string }[]): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const r of rows) {
    let m = out.get(r.member_id);
    if (!m) out.set(r.member_id, (m = new Map()));
    const d = r.entry_date.slice(0, 10);
    m.set(d, (m.get(d) ?? 0) + int(r.minutes));
  }
  return out;
}

/**
 * One person's capacity over a span: base (weekly hours on Monday to Friday, stopping the day
 * before an archive date), the minutes company holidays on their working days remove, and
 * available = base - holidays - time off, where time off logged on a holiday is not taken out
 * a second time. A holiday is not time off: timeOffMinutes is returned as logged.
 */
export function personCapacity(
  weeklyMinutes: number,
  span: { from: string; to: string },
  archivedOn: string | null,
  timeOffMinutes: number,
  memberId: string,
  adj: CapacityAdjustments = NO_ADJUSTMENTS,
): { base: number; holiday: number; available: number } {
  if (!tracksTime(memberId, adj)) return { base: 0, holiday: 0, available: 0 };
  const base = baseCapacityMinutes(weeklyMinutes, span, archivedOn);
  const holiday = holidayMinutes(weeklyMinutes, span, archivedOn, adj.holidays);
  let onHolidays = 0;
  const mine = adj.timeOffOnHolidays.get(memberId);
  if (mine && holiday > 0) {
    for (const [date, minutes] of mine) if (date >= span.from && date <= span.to && adj.holidays.includes(date)) onHolidays += minutes;
  }
  return { base, holiday, available: availableMinutesWithHolidays(base, timeOffMinutes, holiday, onHolidays) };
}

/** Billable divided by available, or null when available is 0. */
export function utilization(billableMinutes: number, available: number): number | null {
  return share(billableMinutes, available);
}

/**
 * An active person counts in every period. An archived person counts only in a period that has
 * started by today and in which they logged time.
 */
export function countsInPeriod(archivedOn: string | null, periodStart: string, today: string, entryCount: number): boolean {
  if (archivedOn === null) return true;
  return entryCount > 0 && periodStart <= today;
}

export type CapacityFigures = {
  baseMinutes: number;
  /** Capacity company holidays take out of base. */
  holidayMinutes: number;
  timeOffMinutes: number;
  availableMinutes: number;
  /** Minutes on every project type except time off. */
  loggedMinutes: number;
  billableMinutes: number;
  /**
   * Billable minutes of the people who track time over available, or null when available is 0.
   * A person with "Tracks time" off adds hours to logged and billable but not to utilization.
   */
  utilization: number | null;
  filters: { logged: EntryFilter; billable: EntryFilter; timeOff: EntryFilter };
};

export type CapacityCell = CapacityFigures & PeriodSpan;

export type CapacityPersonRow = {
  memberId: string;
  name: string;
  archived: boolean;
  weeklyCapacityMinutes: number;
  /** False when the person's "Tracks time" setting is off: no capacity, no utilization. */
  tracksTime: boolean;
  /** One per period, in order; null where the person does not count (archived, no time). */
  cells: (CapacityCell | null)[];
  /** The sum of the person's counted cells. */
  total: CapacityFigures;
};

export type CapacityReport = {
  from: string;
  to: string;
  period: CapacityPeriod;
  today: string;
  periods: PeriodSpan[];
  people: CapacityPersonRow[];
  /** Workspace totals per period and for the whole range, over the people the caller can see. */
  totals: { cells: CapacityCell[]; total: CapacityFigures };
  /** The current month and the next two. null for a manager or a member. */
  soldVsDeliverable: SoldMonth[] | null;
};

/** tracked: billable minutes of the people who track time, the numerator of utilization. */
type Sums = { base: number; holiday: number; timeOff: number; available: number; logged: number; billable: number; tracked: number };
const zero = (): Sums => ({ base: 0, holiday: 0, timeOff: 0, available: 0, logged: 0, billable: 0, tracked: 0 });

function entryFilters(from: string, to: string, memberIds: string[]): CapacityFigures["filters"] {
  const base = { from, to, memberIds };
  return {
    logged: { ...base, projectTypes: WORK_TYPES },
    billable: { ...base, projectTypes: WORK_TYPES, billable: true },
    timeOff: { ...base, projectTypes: ["time_off"] },
  };
}

function toFigures(s: Sums, filters: CapacityFigures["filters"]): CapacityFigures {
  return {
    baseMinutes: s.base,
    holidayMinutes: s.holiday,
    timeOffMinutes: s.timeOff,
    availableMinutes: s.available,
    loggedMinutes: s.logged,
    billableMinutes: s.billable,
    utilization: utilization(s.tracked, s.available),
    filters,
  };
}

function addSums(into: Sums, s: Sums) {
  into.base += s.base;
  into.holiday += s.holiday;
  into.timeOff += s.timeOff;
  into.available += s.available;
  into.logged += s.logged;
  into.billable += s.billable;
  into.tracked += s.tracked;
}

/** Builds the per-person and workspace capacity from the rows of report_capacity. */
export function buildCapacity(
  rows: CapacitySql[],
  range: { from: string; to: string; period: CapacityPeriod; today: string },
  adj: CapacityAdjustments = NO_ADJUSTMENTS,
): Pick<CapacityReport, "periods" | "people" | "totals"> {
  const starts = [...new Set(rows.map((r) => r.period_start))].sort();
  const periods = starts.map((s) => periodSpan(s, range.period, range.from, range.to));
  const index = new Map(starts.map((s, i) => [s, i]));

  const byPerson = new Map<string, CapacitySql[]>();
  for (const r of rows) {
    const list = byPerson.get(r.member_id) ?? [];
    list.push(r);
    byPerson.set(r.member_id, list);
  }

  const periodSums = periods.map(zero);
  const periodPeople = periods.map((): string[] => []);
  const people: CapacityPersonRow[] = [];

  for (const list of byPerson.values()) {
    const first = list[0];
    const archivedOn = first.archived_on;
    const weekly = int(first.weekly_capacity_minutes);
    const cells: (CapacityCell | null)[] = periods.map(() => null);
    const total = zero();
    let counted = false;
    for (const r of list) {
      const i = index.get(r.period_start)!;
      const span = periods[i];
      if (!countsInPeriod(archivedOn, span.start, range.today, int(r.entry_count))) continue;
      counted = true;
      const timeOff = int(r.time_off_minutes);
      const cap = personCapacity(weekly, span, archivedOn, timeOff, first.member_id, adj);
      const s: Sums = {
        base: cap.base,
        holiday: cap.holiday,
        timeOff,
        available: cap.available,
        logged: int(r.logged_minutes),
        billable: int(r.billable_minutes),
        tracked: tracksTime(first.member_id, adj) ? int(r.billable_minutes) : 0,
      };
      cells[i] = { ...span, ...toFigures(s, entryFilters(span.from, span.to, [first.member_id])) };
      addSums(total, s);
      addSums(periodSums[i], s);
      periodPeople[i].push(first.member_id);
    }
    if (!counted) continue;
    people.push({
      memberId: first.member_id,
      name: first.member_name,
      archived: archivedOn !== null,
      weeklyCapacityMinutes: weekly,
      tracksTime: tracksTime(first.member_id, adj),
      cells,
      total: toFigures(total, entryFilters(range.from, range.to, [first.member_id])),
    });
  }

  const all = zero();
  periodSums.forEach((s) => addSums(all, s));
  const everyone = people.map((p) => p.memberId);
  return {
    periods,
    people,
    totals: {
      cells: periods.map((span, i) => ({
        ...span,
        ...toFigures(periodSums[i], entryFilters(span.from, span.to, periodPeople[i])),
      })),
      total: toFigures(all, entryFilters(range.from, range.to, everyone)),
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Sold versus deliverable
// ---------------------------------------------------------------------------------------------

/** A row of public.report_budget_projects, as PostgREST returns it. */
export type BudgetProjectSql = {
  project_id: string;
  project_name: string;
  project_type: "hourly" | "fixed_fee";
  client_id: string;
  client_name: string;
  budget_minutes: number;
  starts_on: string | null;
  ends_on: string;
  logged_minutes: number;
  first_entry_on: string | null;
  last_entry_on: string | null;
};

/** total split into n whole parts that differ by at most 1, larger parts first. */
export function spreadEvenly(total: number, n: number): number[] {
  if (n <= 0) return [];
  const each = Math.floor(total / n);
  const extra = total - each * n;
  return Array.from({ length: n }, (_, i) => each + (i < extra ? 1 : 0));
}

/** The months a budget is spread over: from the current month (or the start month, if later) to the end month. */
export function budgetMonths(currentMonth: string, startsOn: string | null, endsOn: string): string[] {
  const first = startsOn === null ? currentMonth : maxDate(currentMonth, monthOf(startsOn));
  return monthsBetween(first, monthOf(endsOn));
}

export type SoldLine = {
  kind: "retainer" | "budget";
  projectId: string;
  projectName: string;
  clientId: string;
  clientName: string;
  minutes: number;
  /** Budget lines: the budget, the minutes logged to date and what remains to spread. */
  budgetMinutes?: number;
  loggedMinutes?: number;
  remainingMinutes?: number;
  /** Budget lines: the entries behind loggedMinutes. */
  loggedFilter?: EntryFilter;
};

export type SoldMonth = {
  month: string;
  /** The current month counts carried-in retainer minutes; later months count monthly minutes. */
  retainerMinutes: number;
  budgetMinutes: number;
  soldMinutes: number;
  availableMinutes: number;
  /** round(available x billable target / 100). */
  deliverableMinutes: number;
  /** deliverable - sold: positive is minutes still to sell, negative is oversold. */
  differenceMinutes: number;
  lines: SoldLine[];
  /** The time off behind availableMinutes. */
  timeOffFilter: EntryFilter;
};

/** round(available x pct / 100). */
export function deliverableMinutes(available: number, billableTargetPct: number): number {
  return Math.round((available * billableTargetPct) / 100);
}

export function buildSoldVsDeliverable(input: {
  currentMonth: string;
  today: string;
  histories: RetainerHistory[];
  budgets: BudgetProjectSql[];
  /** report_capacity rows with period 'month' covering the three months. */
  capacity: CapacitySql[];
  billableTargetPct: number;
  adjustments?: CapacityAdjustments;
}): SoldMonth[] {
  const months = [0, 1, 2].map((n) => addMonths(input.currentMonth, n));
  const lastDay = monthEndOf(months[2]);
  const capacity = buildCapacity(input.capacity, {
    from: months[0],
    to: lastDay,
    period: "month",
    today: input.today,
  }, input.adjustments);

  const budgetShares = new Map<string, Map<string, number>>();
  for (const b of input.budgets) {
    const remaining = Math.max(0, int(b.budget_minutes) - int(b.logged_minutes));
    const spread = budgetMonths(input.currentMonth, b.starts_on, b.ends_on);
    const parts = spreadEvenly(remaining, spread.length);
    budgetShares.set(b.project_id, new Map(spread.map((m, i) => [m, parts[i]])));
  }

  return months.map((month, mi) => {
    const lines: SoldLine[] = [];
    for (const h of input.histories) {
      const m = activeInMonth(h, month);
      if (!m) continue;
      lines.push({
        kind: "retainer",
        projectId: h.projectId,
        projectName: h.projectName,
        clientId: h.clientId,
        clientName: h.clientName,
        minutes: mi === 0 ? m.allottedMinutes : m.baseMinutes,
      });
    }
    let budget = 0;
    for (const b of input.budgets) {
      const minutes = budgetShares.get(b.project_id)?.get(month);
      if (minutes === undefined) continue;
      budget += minutes;
      const logged = int(b.logged_minutes);
      lines.push({
        kind: "budget",
        projectId: b.project_id,
        projectName: b.project_name,
        clientId: b.client_id,
        clientName: b.client_name,
        minutes,
        budgetMinutes: int(b.budget_minutes),
        loggedMinutes: logged,
        remainingMinutes: Math.max(0, int(b.budget_minutes) - logged),
        loggedFilter:
          b.first_entry_on && b.last_entry_on
            ? { from: b.first_entry_on, to: b.last_entry_on, projectIds: [b.project_id] }
            : undefined,
      });
    }
    const retainer = lines.filter((l) => l.kind === "retainer").reduce((s, l) => s + l.minutes, 0);
    const cell = capacity.totals.cells.find((c) => c.start === month);
    const available = cell?.availableMinutes ?? 0;
    const deliverable = deliverableMinutes(available, input.billableTargetPct);
    const sold = retainer + budget;
    return {
      month,
      retainerMinutes: retainer,
      budgetMinutes: budget,
      soldMinutes: sold,
      availableMinutes: available,
      deliverableMinutes: deliverable,
      differenceMinutes: deliverable - sold,
      lines,
      timeOffFilter: cell?.filters.timeOff ?? { from: month, to: monthEndOf(month), projectTypes: ["time_off"] },
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Missing time
// ---------------------------------------------------------------------------------------------

export type MissingTimeRow = {
  memberId: string;
  name: string;
  weeklyCapacityMinutes: number;
  /** False when "Tracks time" is off: listed for their hours only, never with missing days. */
  tracksTime: boolean;
  /** Every minute logged in the week, time off included. */
  loggedMinutes: number;
  timeOffMinutes: number;
  /** Weekdays with capacity, up to today, with no entries at all. Company holidays are not missing days. */
  missingDays: string[];
  /** The person's entries for the week. */
  filter: EntryFilter;
};

/** Per active person, from report_capacity rows with period 'day' over the seven days. */
export function buildMissingTime(
  rows: CapacitySql[],
  weekStart: string,
  today: string,
  holidays: readonly string[] = [],
  notTracking: ReadonlySet<string> = new Set(),
): MissingTimeRow[] {
  const weekEnd = addDays(weekStart, 6);
  const byPerson = new Map<string, CapacitySql[]>();
  for (const r of rows) {
    if (r.archived_on !== null) continue;
    const list = byPerson.get(r.member_id) ?? [];
    list.push(r);
    byPerson.set(r.member_id, list);
  }
  return [...byPerson.values()].map((list) => {
    const first = list[0];
    const tracks = !notTracking.has(first.member_id);
    const weekly = tracks ? int(first.weekly_capacity_minutes) : 0;
    let logged = 0;
    let timeOff = 0;
    const missing: string[] = [];
    for (const r of list) {
      logged += int(r.logged_minutes) + int(r.time_off_minutes);
      timeOff += int(r.time_off_minutes);
      if (int(r.entry_count) === 0 && r.period_start <= today && capacityOn(r.period_start, weekly) > 0 && !holidays.includes(r.period_start.slice(0, 10))) {
        missing.push(r.period_start);
      }
    }
    return {
      memberId: first.member_id,
      name: first.member_name,
      weeklyCapacityMinutes: weekly,
      tracksTime: tracks,
      loggedMinutes: logged,
      timeOffMinutes: timeOff,
      missingDays: missing.sort(),
      filter: { from: weekStart, to: weekEnd, memberIds: [first.member_id] },
    };
  });
}
