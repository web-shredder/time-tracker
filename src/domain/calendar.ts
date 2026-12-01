import { dailyCapacity, weekOf } from "./week";
import { addDays } from "./zoned";

/** 0 = Monday ... 6 = Sunday, matching the order of dailyCapacity. */
function mondayIndex(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
}

/** A person's capacity in minutes on one date. */
export function capacityOn(date: string, weeklyMinutes: number): number {
  return dailyCapacity(weeklyMinutes)[mondayIndex(date)];
}

/** Capacity for each day of the week that contains `date`, in the order weekOf returns. */
export function weekCapacity(date: string, weekStartsOn: 0 | 1, weeklyMinutes: number): number[] {
  return weekOf(date, weekStartsOn).map((d) => capacityOn(d, weeklyMinutes));
}

/**
 * The closest earlier date with capacity, so "Copy previous day" on a Monday copies Friday.
 * Falls back to the day before when the person has no capacity on any day.
 */
export function previousWorkday(date: string, weeklyMinutes: number): string {
  for (let back = 1; back <= 7; back++) {
    const d = addDays(date, -back);
    if (capacityOn(d, weeklyMinutes) > 0) return d;
  }
  return addDays(date, -1);
}
