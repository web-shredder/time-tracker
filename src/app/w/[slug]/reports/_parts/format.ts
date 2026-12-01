// Number, date and link formats shared by the report screens. Hours are written with two
// decimals so a column of them lines up; money is whole dollars.

import { addMonths, monthEndOf, monthOf, weekStartOf } from "@/domain/reports/dates";
import { filterToSearchParams, type EntryFilter } from "@/domain/reports/filter";
import { addDays } from "@/domain/zoned";

/** Minutes as hours with two decimals: 450 is "7.50", 72000 is "1,200.00". */
export function hours(minutes: number): string {
  return (minutes / 60).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Minutes as hours without trailing zeros, for sentences: 450 is "7.5", 2520 is "42". */
export function hoursShort(minutes: number): string {
  return (Math.round((minutes / 60) * 100) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });
}

/** Cents as whole dollars: 450000 is "$4,500", -1250 is "-$13". */
export function money(cents: number): string {
  const rounded = Math.round(cents / 100);
  const text = `$${Math.abs(rounded).toLocaleString("en-US")}`;
  return rounded < 0 ? `-${text}` : text;
}

/** A share between 0 and 1 as a whole percent. */
export function percent(share: number): string {
  return `${Math.round(share * 100)}%`;
}

function utc(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}

/** "2026-11-01" as "November 2026", or "Nov 2026" when short. */
export function monthName(date: string, short = false): string {
  return utc(monthOf(date)).toLocaleDateString("en-US", { timeZone: "UTC", month: short ? "short" : "long", year: "numeric" });
}

/** "2026-11-01" as "Nov", the month alone. */
export function monthShort(date: string): string {
  return utc(date).toLocaleDateString("en-US", { timeZone: "UTC", month: "short" });
}

/** "2026-11-04" as "Nov 4". */
export function dayName(date: string): string {
  return utc(date).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
}

/** "2026-11-04" as "Wed". */
export function weekdayName(date: string): string {
  return utc(date).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short" });
}

/** A date range as "Nov 1 to 30, 2026", "Nov 30 to Dec 6, 2026" or "Dec 28, 2026 to Jan 3, 2027". */
export function rangeName(from: string, to: string): string {
  if (from === to) return `${dayName(from)}, ${from.slice(0, 4)}`;
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  const sameMonth = sameYear && from.slice(0, 7) === to.slice(0, 7);
  if (sameMonth) return `${dayName(from)} to ${Number(to.slice(8))}, ${to.slice(0, 4)}`;
  if (sameYear) return `${dayName(from)} to ${dayName(to)}, ${to.slice(0, 4)}`;
  return `${dayName(from)}, ${from.slice(0, 4)} to ${dayName(to)}, ${to.slice(0, 4)}`;
}

export type RangePreset = "this-week" | "last-week" | "this-month" | "last-month" | "this-quarter" | "this-year" | "custom";

export const RANGE_PRESETS: { value: RangePreset; label: string }[] = [
  { value: "this-week", label: "This week" },
  { value: "last-week", label: "Last week" },
  { value: "this-month", label: "This month" },
  { value: "last-month", label: "Last month" },
  { value: "this-quarter", label: "This quarter" },
  { value: "this-year", label: "This year" },
  { value: "custom", label: "Custom" },
];

/** The dates of a preset on today. */
export function presetRange(preset: Exclude<RangePreset, "custom">, today: string, weekStartsOn: 0 | 1): { from: string; to: string } {
  const week = weekStartOf(today, weekStartsOn);
  const month = monthOf(today);
  switch (preset) {
    case "this-week":
      return { from: week, to: addDays(week, 6) };
    case "last-week":
      return { from: addDays(week, -7), to: addDays(week, -1) };
    case "this-month":
      return { from: month, to: monthEndOf(month) };
    case "last-month": {
      const last = addMonths(month, -1);
      return { from: last, to: monthEndOf(last) };
    }
    case "this-quarter": {
      const m = Number(today.slice(5, 7));
      const first = `${today.slice(0, 4)}-${String(m - ((m - 1) % 3)).padStart(2, "0")}-01`;
      return { from: first, to: monthEndOf(addMonths(first, 2)) };
    }
    case "this-year":
      return { from: `${today.slice(0, 4)}-01-01`, to: `${today.slice(0, 4)}-12-31` };
  }
}

/** The preset whose dates match the range on today, or "custom". */
export function presetOf(from: string, to: string, today: string, weekStartsOn: 0 | 1): RangePreset {
  for (const p of RANGE_PRESETS) {
    if (p.value === "custom") continue;
    const r = presetRange(p.value, today, weekStartsOn);
    if (r.from === from && r.to === to) return p.value;
  }
  return "custom";
}

/** The Time report's entry list for a filter: the link behind every report figure. */
export function entriesHref(slug: string, filter: EntryFilter): string {
  const params = filterToSearchParams(filter);
  params.set("view", "entries");
  return `/w/${slug}/reports/time?${params.toString()}`;
}

/** A search parameter as one string, or "" when missing or repeated. */
export function param(value: string | string[] | undefined): string {
  return typeof value === "string" ? value : "";
}

/** The search parameters as URLSearchParams, keeping repeated keys. */
export function toSearchParams(query: Record<string, string | string[] | undefined>): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (Array.isArray(value)) for (const v of value) params.append(key, v);
    else if (value !== undefined) params.set(key, value);
  }
  return params;
}

/** Minutes as whole hours for charts and sentences: 29,130 is "486". */
export function hoursWhole(minutes: number): string {
  return Math.round(minutes / 60).toLocaleString("en-US");
}

/** Cents as short dollars for chart labels: "$950", "$4.5k", "$43k", "$1.2m". */
export function moneyShort(cents: number): string {
  const d = Math.round(cents / 100);
  const a = Math.abs(d);
  const sign = d < 0 ? "-" : "";
  if (a < 1000) return `${sign}$${a}`;
  if (a < 10_000) return `${sign}$${(a / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (a < 1_000_000) return `${sign}$${Math.round(a / 1000)}k`;
  return `${sign}$${(a / 1_000_000).toFixed(1).replace(/\.0$/, "")}m`;
}

/** The Time report's groups for a filter, grouped by group. */
export function groupsHref(slug: string, filter: EntryFilter, group: string): string {
  const params = filterToSearchParams(filter);
  params.set("group", group);
  return `/w/${slug}/reports/time?${params.toString()}`;
}
