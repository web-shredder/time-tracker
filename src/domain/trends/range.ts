// The period of a Trends screen: a range of months ending with the current month, or on the
// Team screen the last 13 weeks. The current month (or week) is partial: it is drawn, marked
// "to date", and left out of comparisons and flags, which use complete periods only.

import { addMonths, monthEndOf, monthOf, monthsBetween, weekStartOf } from "../reports/dates";
import { addDays } from "../zoned";

export type RangeKey = "3" | "6" | "12" | "24" | "ytd";
export const RANGE_KEYS: RangeKey[] = ["3", "6", "12", "24", "ytd"];
export const DEFAULT_RANGE: RangeKey = "12";

export const RANGE_LABELS: Record<RangeKey, string> = {
  "3": "Last 3 months",
  "6": "Last 6 months",
  "12": "Last 12 months",
  "24": "Last 24 months",
  ytd: "Year to date",
};

/** The Team screen's weekly view covers this many weeks, the current one included. */
export const WEEKS = 13;

export function parseRange(value: string | undefined | null): RangeKey {
  return RANGE_KEYS.includes(value as RangeKey) ? (value as RangeKey) : DEFAULT_RANGE;
}

export type MonthRange = {
  key: RangeKey;
  /** First day of the first month. */
  from: string;
  /** today: the range ends today, in the current month. */
  to: string;
  /** First day of each month, oldest first; the last is the current month. */
  months: string[];
  /** The current month, which is partial. */
  current: string;
  /** Complete months in the range, oldest first. */
  complete: string[];
};

export function monthRange(key: RangeKey, today: string): MonthRange {
  const current = monthOf(today);
  const from = key === "ytd" ? `${today.slice(0, 4)}-01-01` : addMonths(current, -(Number(key) - 1));
  const months = monthsBetween(from, current);
  return { key, from, to: today, months, current, complete: months.slice(0, -1) };
}

/** The same number of months immediately before the range, for "against the period before". */
export function priorRange(range: MonthRange): { from: string; to: string; months: string[] } {
  const n = range.months.length;
  const from = addMonths(range.from, -n);
  const to = addDays(range.from, -1);
  return { from, to, months: monthsBetween(from, monthOf(to)) };
}

export type WeekRange = {
  from: string;
  to: string;
  /** First day of each week, oldest first; the last is the current week. */
  weeks: string[];
  current: string;
};

export function weekRange(today: string, weekStartsOn: 0 | 1, count = WEEKS): WeekRange {
  const current = weekStartOf(today, weekStartsOn);
  const weeks = Array.from({ length: count }, (_, i) => addDays(current, -7 * (count - 1 - i)));
  return { from: weeks[0], to: today, weeks, current };
}

/** The weeks that start within from..to, for weekly counts over a month range. */
export function weeksIn(from: string, to: string, weekStartsOn: 0 | 1): string[] {
  const out: string[] = [];
  for (let w = weekStartOf(from, weekStartsOn); w <= to; w = addDays(w, 7)) out.push(w);
  return out;
}

/** "2026-11-01" is in Q4 2026: the quarter's first day. */
export function quarterOf(month: string): string {
  const m = Number(month.slice(5, 7));
  return `${month.slice(0, 4)}-${String(m - ((m - 1) % 3)).padStart(2, "0")}-01`;
}

export function quarterEnd(quarter: string): string {
  return monthEndOf(addMonths(quarter, 2));
}

/** Retainer allotments before this date come from today's terms (the previous system kept no history). */
export const TERMS_HISTORY_FROM = "2026-11-30";
