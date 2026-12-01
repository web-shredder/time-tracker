/**
 * Company holidays: the United States federal holidays for a year, and capacity with holidays
 * taken out. A holiday removes a person's capacity on that date only when the date is one of
 * their working days (capacityOn > 0), so a holiday on a Saturday changes nothing.
 */
import { capacityOn } from "./calendar";
import { addDays } from "./zoned";

export type Holiday = { date: string; name: string };

function iso(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** 0 = Sunday ... 6 = Saturday. */
function dow(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** The n-th given weekday (0 = Sunday) of a month; n = -1 for the last one. */
function nthWeekday(y: number, m: number, weekday: number, n: number): string {
  if (n > 0) {
    const first = iso(y, m, 1);
    return addDays(first, ((weekday - dow(first) + 7) % 7) + (n - 1) * 7);
  }
  const last = addDays(m === 12 ? iso(y + 1, 1, 1) : iso(y, m + 1, 1), -1);
  return addDays(last, -((dow(last) - weekday + 7) % 7));
}

/** A fixed-date holiday on a Saturday is observed the Friday before; on a Sunday, the Monday after. */
function observed(date: string): string {
  const d = dow(date);
  return d === 6 ? addDays(date, -1) : d === 0 ? addDays(date, 1) : date;
}

function federalFor(y: number): Holiday[] {
  const fixed = (m: number, d: number, name: string): Holiday => {
    const actual = iso(y, m, d);
    const date = observed(actual);
    return { date, name: date === actual ? name : `${name} (observed)` };
  };
  return [
    fixed(1, 1, "New Year's Day"),
    { date: nthWeekday(y, 1, 1, 3), name: "Birthday of Martin Luther King, Jr." },
    { date: nthWeekday(y, 2, 1, 3), name: "Washington's Birthday" },
    { date: nthWeekday(y, 5, 1, -1), name: "Memorial Day" },
    fixed(6, 19, "Juneteenth National Independence Day"),
    fixed(7, 4, "Independence Day"),
    { date: nthWeekday(y, 9, 1, 1), name: "Labor Day" },
    { date: nthWeekday(y, 10, 1, 2), name: "Columbus Day" },
    fixed(11, 11, "Veterans Day"),
    { date: nthWeekday(y, 11, 4, 4), name: "Thanksgiving Day" },
    fixed(12, 25, "Christmas Day"),
  ];
}

/**
 * The United States federal holidays observed in a calendar year (5 U.S.C. 6103), on their
 * observed dates. When January 1 of the next year is a Saturday, its observed Friday,
 * December 31, belongs to this year; when this year's January 1 is a Saturday, it is observed
 * in the year before and is not listed.
 */
export function usFederalHolidays(year: number): Holiday[] {
  const prefix = `${year}-`;
  return [...federalFor(year), ...federalFor(year + 1)]
    .filter((h) => h.date.startsWith(prefix))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Capacity minutes that holidays remove for one person over a span: the person's capacity on
 * each distinct holiday date from `from` to `to`, stopping the day before `archivedOn`.
 */
export function holidayMinutes(
  weeklyMinutes: number,
  span: { from: string; to: string },
  archivedOn: string | null,
  holidayDates: Iterable<string>,
): number {
  const last = archivedOn === null || span.to < addDays(archivedOn, -1) ? span.to : addDays(archivedOn, -1);
  let total = 0;
  for (const date of new Set(holidayDates)) {
    if (date >= span.from && date <= last) total += capacityOn(date, weeklyMinutes);
  }
  return total;
}

/**
 * Base capacity minus holidays on working days minus time off, never below 0. Time off logged on
 * a holiday is not taken out twice: `timeOffOnHolidaysMinutes` (time off entries dated on a
 * holiday) is subtracted from time off, up to the holiday minutes.
 * The holidays variant of availableMinutes in src/domain/reports/capacity.ts.
 */
export function availableMinutesWithHolidays(
  baseMinutes: number,
  timeOffMinutes: number,
  holidayMins: number,
  timeOffOnHolidaysMinutes = 0,
): number {
  const overlap = Math.min(Math.max(0, timeOffOnHolidaysMinutes), holidayMins);
  return Math.max(0, baseMinutes - holidayMins - (timeOffMinutes - overlap));
}
