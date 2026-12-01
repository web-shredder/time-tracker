// Integer arithmetic shared by the reports. Durations are whole minutes and money is integer
// cents. Money sums come from the database as cent-minutes (minutes x hourly rate in cents), and
// each formula divides and rounds once, at the end.

/** A whole number from a database value (number, numeric string or bigint). */
export function int(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && value !== "") return Number(value);
  return 0;
}

/** Like int, but null stays null. */
export function intOrNull(value: unknown): number | null {
  return value === null || value === undefined ? null : int(value);
}

/** Cents from cent-minutes: round(cent-minutes / 60). */
export function centsFromCentMinutes(centMinutes: number): number {
  return Math.round(centMinutes / 60);
}

/**
 * Whole cents of several amounts, each rounded on its own and then added: sum of
 * round(cent-minutes / 60). A parent's total is then exactly the sum of the totals shown for its
 * parts, never a cent off as rounding the summed cent-minutes once can be.
 */
export function sumCents(centMinutes: Iterable<number | null>): number {
  let total = 0;
  for (const cm of centMinutes) total += cm === null ? 0 : centsFromCentMinutes(cm);
  return total;
}

/** Amount in cents of minutes at an hourly rate in cents: round(minutes x rate / 60). */
export function amountCents(minutes: number, rateCents: number): number {
  return Math.round((minutes * rateCents) / 60);
}

/** Cents per hour: round(cents x 60 / minutes), or null when there are no minutes. */
export function perHourCents(cents: number, minutes: number): number | null {
  if (minutes <= 0) return null;
  return Math.round((cents * 60) / minutes);
}

/** Cents per hour from cent-minutes: round(cent-minutes / minutes), or null without minutes. */
export function perHourFromCentMinutes(centMinutes: number, minutes: number): number | null {
  if (minutes <= 0) return null;
  return Math.round(centMinutes / minutes);
}

/** A share between 0 and 1, or null when the whole is 0. */
export function share(part: number, whole: number): number | null {
  return whole > 0 ? part / whole : null;
}
