// Team health: per person over a range, logged hours against capacity, utilization against the
// target, workload and logging signals. These are signals for a manager to discuss with the
// person, not scores: there is no composite score, no ranking, and rows stay in name order.
//
//   available        weekly capacity spread over Monday to Friday, minus company holidays on
//                    working days and time off (Capacity report)
//   logged           minutes on every project type except time off
//   utilization      billable minutes / available minutes over the range
//   week over        a complete week with logged minutes more than 110% of available
//   week under half  a complete week with logged minutes under 50% of available
//   internal share   minutes on internal projects / logged minutes
//   clients a month  the average number of clients with client work per complete month
//   logging delay    the days from an entry's date to the day it was created, entries written by
//                    a person (imported entries left out): the median, and the share over 3 days
//
// Signals, each with its reason in words:
//   3 or more weeks over in a row           "Over capacity 5 weeks in a row"
//   else 4 or more weeks over               "Over capacity 4 weeks in this range"
//   4 or more weeks under half, for a person "Under half of capacity 6 weeks"
//   who logged time in at least half of the
//   complete weeks (someone who does not log
//   time is not under capacity)
//   a median delay of 3 days or more        "Entries logged a median of 6 days late"
//   else 30% or more of 10 or more entries  "35% of entries logged more than 3 days late"
//   more than 3 days late

import { countsInPeriod, NO_ADJUSTMENTS, periodSpan, personCapacity, tracksTime, type CapacityAdjustments, type CapacitySql } from "../reports/capacity";
import { addDays } from "../zoned";
import { int, share } from "../reports/numbers";
import type { EntryFilter } from "../reports/filter";
import { monthEndOf } from "../reports/dates";
import type { MemberLoggingSql, MemberMonthSql } from "./sql";

export const TEAM_RULES = {
  overRatio: 1.1,
  underRatio: 0.5,
  overRun: 3,
  overWeeks: 4,
  underWeeks: 4,
  medianDelayDays: 3,
  lateDays: 3,
  lateShare: 0.3,
  lateMinEntries: 10,
} as const;

export type TeamSignal = { kind: "over_run" | "over_weeks" | "under" | "late_median" | "late_share"; text: string };

export type TeamPoint = {
  /** First day of the week or month. */
  start: string;
  partial: boolean;
  loggedMinutes: number;
  availableMinutes: number;
  filter: EntryFilter;
};

export type TeamRow = {
  memberId: string;
  name: string;
  points: TeamPoint[];
  loggedMinutes: number;
  billableMinutes: number;
  availableMinutes: number;
  utilization: number | null;
  completeWeeks: number;
  weeksOver: number;
  longestOverRun: number;
  weeksUnderHalf: number;
  timeOffMinutes: number;
  internalShare: number | null;
  clientsPerMonth: number | null;
  entries: number;
  medianDelayDays: number | null;
  lateShare: number | null;
  signals: TeamSignal[];
  filters: { logged: EntryFilter; timeOff: EntryFilter; internal: EntryFilter };
};

export type TeamHealth = { rows: TeamRow[]; targetPct: number; bucket: "month" | "week" };

type Acc = { logged: number; billable: number; available: number; timeOff: number };

function sumPeriods(rows: CapacitySql[], from: string, to: string, period: "week" | "month", today: string, adj: CapacityAdjustments) {
  const byPerson = new Map<string, Map<string, Acc & { start: string }>>();
  for (const r of rows) {
    const start = r.period_start.slice(0, 10);
    if (!countsInPeriod(r.archived_on, start, today, int(r.entry_count))) continue;
    const span = periodSpan(start, period, from, to);
    const timeOff = int(r.time_off_minutes);
    const { available } = personCapacity(int(r.weekly_capacity_minutes), span, r.archived_on, timeOff, r.member_id, adj);
    let m = byPerson.get(r.member_id);
    if (!m) byPerson.set(r.member_id, (m = new Map()));
    m.set(start, { start, logged: int(r.logged_minutes), billable: int(r.billable_minutes), available, timeOff });
  }
  return byPerson;
}

export function overRuns(flags: boolean[]): { count: number; longest: number } {
  let count = 0;
  let run = 0;
  let longest = 0;
  for (const f of flags) {
    if (f) {
      count++;
      run++;
      longest = Math.max(longest, run);
    } else run = 0;
  }
  return { count, longest };
}

export function buildTeamHealth(input: {
  from: string;
  to: string;
  today: string;
  /** The sparkline's periods: months of the range, or the last 13 weeks. */
  bucket: "month" | "week";
  points: string[];
  /** report_capacity by week over from..to: the weekly counts. */
  weekly: CapacitySql[];
  /** report_capacity by bucket over the points, for the sparkline. Same as weekly when bucket is week. */
  periodic: CapacitySql[];
  memberMonths: MemberMonthSql[];
  logging: MemberLoggingSql[];
  targetPct: number;
  /** Company holidays and time off on them, for available minutes. */
  adjustments?: CapacityAdjustments;
}): TeamHealth {
  const { from, to, today, bucket } = input;
  const adj = input.adjustments ?? NO_ADJUSTMENTS;
  const weekly = sumPeriods(input.weekly, from, to, "week", today, adj);
  const periodicFrom = input.points[0] ?? from;
  const periodic = bucket === "week" ? sumPeriods(input.periodic, periodicFrom, to, "week", today, adj) : sumPeriods(input.periodic, from, to, "month", today, adj);
  const names = new Map(input.weekly.map((r) => [r.member_id, r.member_name]));
  for (const r of input.periodic) names.set(r.member_id, r.member_name);

  // A person with "Tracks time" off has no capacity to measure, so Team health leaves them out.
  const rows: TeamRow[] = [...names.entries()].filter(([memberId]) => tracksTime(memberId, adj)).map(([memberId, name]) => {
    const weeks = [...(weekly.get(memberId)?.values() ?? [])].sort((a, b) => a.start.localeCompare(b.start));
    // Complete weeks: the week ended before today.
    const complete = weeks.filter((w) => addDays(w.start, 6) < today);
    const over = overRuns(complete.map((w) => w.available > 0 && w.logged > w.available * TEAM_RULES.overRatio));
    const weeksUnderHalf = complete.filter((w) => w.available > 0 && w.logged < w.available * TEAM_RULES.underRatio).length;
    const totals = weeks.reduce(
      (s, w) => ({ logged: s.logged + w.logged, billable: s.billable + w.billable, available: s.available + w.available, timeOff: s.timeOff + w.timeOff }),
      { logged: 0, billable: 0, available: 0, timeOff: 0 },
    );

    const per = periodic.get(memberId);
    const points: TeamPoint[] = input.points.map((start) => {
      const p = per?.get(start);
      const end = bucket === "week" ? addDays(start, 6) : monthEndOf(start);
      return {
        start,
        partial: end >= today,
        loggedMinutes: p?.logged ?? 0,
        availableMinutes: p?.available ?? 0,
        filter: { from: start, to: end < to ? end : to, memberIds: [memberId] },
      };
    });

    const mm = input.memberMonths.filter((r) => r.member_id === memberId);
    const internal = mm.reduce((s, r) => s + int(r.internal_minutes), 0);
    const currentMonth = `${today.slice(0, 7)}-01`;
    const completeMonths = mm.filter((r) => r.month.slice(0, 10) < currentMonth && int(r.client_count) > 0);
    const clientsPerMonth = completeMonths.length ? completeMonths.reduce((s, r) => s + int(r.client_count), 0) / completeMonths.length : null;

    const log = input.logging.find((r) => r.member_id === memberId);
    const entries = log ? int(log.entries) : 0;
    const median = log && log.median_delay_days !== null ? Number(log.median_delay_days) : null;
    const lateShare = log && entries > 0 ? int(log.late_entries) / entries : null;

    const signals: TeamSignal[] = [];
    if (over.longest >= TEAM_RULES.overRun) signals.push({ kind: "over_run", text: `Over capacity ${over.longest} weeks in a row` });
    else if (over.count >= TEAM_RULES.overWeeks) signals.push({ kind: "over_weeks", text: `Over capacity ${over.count} weeks in this range` });
    const weeksLogged = complete.filter((w) => w.logged > 0).length;
    if (weeksUnderHalf >= TEAM_RULES.underWeeks && weeksLogged * 2 >= complete.length)
      signals.push({ kind: "under", text: `Under half of capacity ${weeksUnderHalf} weeks` });
    if (median !== null && median >= TEAM_RULES.medianDelayDays) {
      const d = Math.round(median);
      signals.push({ kind: "late_median", text: `Entries logged a median of ${d} ${d === 1 ? "day" : "days"} late` });
    } else if (lateShare !== null && entries >= TEAM_RULES.lateMinEntries && lateShare >= TEAM_RULES.lateShare)
      signals.push({ kind: "late_share", text: `${Math.round(lateShare * 100)}% of entries logged more than 3 days late` });

    const all = { from, to, memberIds: [memberId] };
    return {
      memberId,
      name,
      points,
      loggedMinutes: totals.logged,
      billableMinutes: totals.billable,
      availableMinutes: totals.available,
      utilization: share(totals.billable, totals.available),
      completeWeeks: complete.length,
      weeksOver: over.count,
      longestOverRun: over.longest,
      weeksUnderHalf,
      timeOffMinutes: totals.timeOff,
      internalShare: share(internal, totals.logged),
      clientsPerMonth,
      entries,
      medianDelayDays: median,
      lateShare,
      signals,
      filters: {
        logged: { ...all, projectTypes: ["retainer", "fixed_fee", "hourly", "internal"] },
        timeOff: { ...all, projectTypes: ["time_off"] },
        internal: { ...all, projectTypes: ["internal"] },
      },
    };
  });

  rows.sort((a, b) => a.name.localeCompare(b.name));
  return { rows, targetPct: input.targetPct, bucket };
}
