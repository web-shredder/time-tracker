// Calendar helpers for the reports. Dates are plain "YYYY-MM-DD" strings; a month is written
// as its first day. Working days are Monday to Friday.

import { dailyCapacity } from "../week";
import { addDays } from "../zoned";

function ymd(date: string): [number, number, number] {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new Error(`Invalid ISO date: ${date}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** The first day of the month that contains date. */
export function monthOf(date: string): string {
  ymd(date);
  return `${date.slice(0, 7)}-01`;
}

/** The first day of the month n months after the month that contains date. */
export function addMonths(date: string, n: number): string {
  const [y, m] = ymd(date);
  const index = y * 12 + (m - 1) + n;
  const year = Math.floor(index / 12);
  const month = index - year * 12 + 1;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-01`;
}

/** The last day of the month that contains date. */
export function monthEndOf(date: string): string {
  return addDays(addMonths(date, 1), -1);
}

/** Whole months from a's month to b's month: 2026-08-xx to 2026-10-xx is 2. */
export function monthDiff(a: string, b: string): number {
  const [ya, ma] = ymd(a);
  const [yb, mb] = ymd(b);
  return (yb - ya) * 12 + (mb - ma);
}

/** The first day of each month from from's month to to's month, inclusive. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = monthOf(from); m <= to; m = addMonths(m, 1)) out.push(m);
  return out;
}

/** 0 = Monday ... 6 = Sunday, the order of dailyCapacity. */
export function mondayIndex(date: string): number {
  const [y, m, d] = ymd(date);
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
}

export function isWeekday(date: string): boolean {
  return mondayIndex(date) < 5;
}

/** The first day of the week that contains date, for weeks starting Sunday (0) or Monday (1). */
export function weekStartOf(date: string, weekStartsOn: 0 | 1): string {
  const sundayIndex = (mondayIndex(date) + 1) % 7;
  return addDays(date, -((sundayIndex - weekStartsOn + 7) % 7));
}

export function minDate(a: string, b: string): string {
  return a < b ? a : b;
}

export function maxDate(a: string, b: string): string {
  return a > b ? a : b;
}

/** Days from from to to, both included; 0 when to is before from. */
export function dayCount(from: string, to: string): number {
  if (to < from) return 0;
  const [y1, m1, d1] = ymd(from);
  const [y2, m2, d2] = ymd(to);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000) + 1;
}

/** Monday-to-Friday days from from to to, both included. */
export function weekdaysBetween(from: string, to: string): number {
  const days = dayCount(from, to);
  const full = Math.floor(days / 7) * 5;
  let rest = 0;
  const start = mondayIndex(from);
  for (let i = 0; i < days % 7; i++) if ((start + i) % 7 < 5) rest++;
  return full + rest;
}

/**
 * Base capacity in minutes from from to to, both included: the weekly capacity spread over
 * Monday to Friday the way the Time screen spreads it (dailyCapacity).
 */
export function capacityBetween(weeklyMinutes: number, from: string, to: string): number {
  const days = dayCount(from, to);
  if (days === 0) return 0;
  const perDay = dailyCapacity(weeklyMinutes);
  const perWeek = perDay.reduce((a, b) => a + b, 0);
  let total = Math.floor(days / 7) * perWeek;
  const start = mondayIndex(from);
  for (let i = 0; i < days % 7; i++) total += perDay[(start + i) % 7];
  return total;
}
