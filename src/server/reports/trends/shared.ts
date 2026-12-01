import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addMonths, minDate, monthEndOf, monthOf, weekStartOf } from "@/domain/reports/dates";
import { addDays } from "@/domain/zoned";
import { rpcRows } from "../shared";

/**
 * Rows of a range report function, fetched in pieces of `months` months (39 weeks for weekly
 * rows) at the same time. Each piece should stay under PostgREST's 1,000-row page, so a long
 * range costs one round trip instead of several in a row; pieces are few and large, because
 * the database runs them at the same time on shared CPU. Pieces start on a month (or, with weekStartsOn, on a week) after the first,
 * so no month or week is split between two pieces. extra holds the function's other arguments.
 */
export async function rowsByYear<T>(
  db: SupabaseClient,
  fn: string,
  ws: string,
  from: string,
  to: string,
  extra: Record<string, unknown> = {},
  weekStartsOn: 0 | 1 | null = null,
  months = 12,
): Promise<T[]> {
  const pieces: { from: string; to: string }[] = [];
  if (weekStartsOn === null) {
    for (let start = from; start <= to; start = addMonths(monthOf(start), months)) {
      pieces.push({ from: start, to: minDate(monthEndOf(addMonths(monthOf(start), months - 1)), to) });
    }
  } else {
    for (let start = from; start <= to; start = addDays(weekStartOf(start, weekStartsOn), 39 * 7)) {
      pieces.push({ from: start, to: minDate(addDays(weekStartOf(start, weekStartsOn), 39 * 7 - 1), to) });
    }
  }
  const parts = await Promise.all(pieces.map((p) => rpcRows<T>(db, fn, { p_ws: ws, p_from: p.from, p_to: p.to, ...extra })));
  return parts.flat();
}

/**
 * Months of retainer history read before a trend's first month, for rollover. Rollover reaches
 * back at most 3 months, so 6 months settles each allotment except after a long unbroken chain
 * of carried hours; the Retainers report reads 36 months for the exact figure.
 */
export const TREND_ROLLOVER_HISTORY = 6;

/** Server time of a loader, logged outside production so screens can be checked against 500 ms. */
export function timed<T>(label: string, work: Promise<T>): Promise<T> {
  if (process.env.NODE_ENV === "production") return work;
  const start = performance.now();
  return work.finally(() => console.log(`[trends] ${label} ${Math.round(performance.now() - start)} ms`));
}
