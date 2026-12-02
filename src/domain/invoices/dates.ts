// Dates for invoices: due dates from payment terms, recurring schedules, and aging. Plain
// YYYY-MM-DD strings in the workspace's calendar; no time zones here.

export type PaymentTerm = "upon_receipt" | "net_15" | "net_30" | "net_45" | "net_60" | "custom";

export const PAYMENT_TERMS: { value: Exclude<PaymentTerm, "custom">; label: string; days: number }[] = [
  { value: "upon_receipt", label: "Upon receipt", days: 0 },
  { value: "net_15", label: "Net 15", days: 15 },
  { value: "net_30", label: "Net 30", days: 30 },
  { value: "net_45", label: "Net 45", days: 45 },
  { value: "net_60", label: "Net 60", days: 60 },
];

export function termLabel(term: PaymentTerm): string {
  return PAYMENT_TERMS.find((t) => t.value === term)?.label ?? "Custom due date";
}

const utc = (d: string) => new Date(`${d}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);

export function addDaysTo(date: string, days: number): string {
  const d = utc(date);
  d.setUTCDate(d.getUTCDate() + days);
  return iso(d);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((utc(to).getTime() - utc(from).getTime()) / 86_400_000);
}

/** The due date of a term from the issue date; custom keeps the given date. */
export function dueDateFor(issueDate: string, term: PaymentTerm, custom?: string): string {
  if (term === "custom") return custom && custom >= issueDate ? custom : issueDate;
  return addDaysTo(issueDate, PAYMENT_TERMS.find((t) => t.value === term)?.days ?? 30);
}

function daysInMonth(year: number, month0: number): number {
  return new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();
}

/** The anchor's day of the month, months later; the 31st is the last day of a shorter month. */
export function addMonthsKeepDay(anchor: string, months: number): string {
  const [y, m, d] = anchor.split("-").map(Number);
  const total = y * 12 + (m - 1) + months;
  const year = Math.floor(total / 12);
  const month0 = total % 12;
  const day = Math.min(d, daysInMonth(year, month0));
  return `${year}-${String(month0 + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export type Frequency = "monthly" | "quarterly" | "yearly" | "weeks";

/** The k-th date of a schedule (k = 0 is the anchor). */
export function scheduleDate(anchor: string, frequency: Frequency, k: number, everyWeeks = 1): string {
  switch (frequency) {
    case "monthly":
      return addMonthsKeepDay(anchor, k);
    case "quarterly":
      return addMonthsKeepDay(anchor, 3 * k);
    case "yearly":
      return addMonthsKeepDay(anchor, 12 * k);
    case "weeks":
      return addDaysTo(anchor, 7 * everyWeeks * k);
  }
}

/** The first date of the schedule after `after`, or null when that passes ends_on. */
export function nextScheduleDate(anchor: string, frequency: Frequency, after: string, everyWeeks = 1, endsOn: string | null = null): string | null {
  if (frequency === "weeks" && (!Number.isInteger(everyWeeks) || everyWeeks < 1)) throw new Error("everyWeeks must be a whole number of weeks");
  if (anchor > after) return endsOn && anchor > endsOn ? null : anchor;
  // A first guess from the gap, then step forward.
  let k = 0;
  if (frequency === "weeks") k = Math.max(0, Math.floor(daysBetween(anchor, after) / (7 * everyWeeks)));
  else {
    const months = (Number(after.slice(0, 4)) - Number(anchor.slice(0, 4))) * 12 + (Number(after.slice(5, 7)) - Number(anchor.slice(5, 7)));
    const step = frequency === "monthly" ? 1 : frequency === "quarterly" ? 3 : 12;
    k = Math.max(0, Math.floor(months / step) - 1);
  }
  let date = scheduleDate(anchor, frequency, k, everyWeeks);
  while (date <= after) {
    k += 1;
    date = scheduleDate(anchor, frequency, k, everyWeeks);
  }
  return endsOn && date > endsOn ? null : date;
}

/** The first day of the month of a date. */
export function monthStartOf(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

/** The last day of the month of a date. */
export function monthEndDay(date: string): string {
  const [y, m] = date.split("-").map(Number);
  return `${date.slice(0, 7)}-${String(daysInMonth(y, m - 1)).padStart(2, "0")}`;
}

/** The previous calendar month of a date, as its first and last day. */
export function lastMonthRange(today: string): { from: string; to: string } {
  const first = addMonthsKeepDay(monthStartOf(today), -1);
  return { from: first, to: monthEndDay(first) };
}

export type AgingBucket = "current" | "1_30" | "31_60" | "61_90" | "over_90";

export const AGING_LABELS: Record<AgingBucket, string> = {
  current: "Not yet due",
  "1_30": "1 to 30 days late",
  "31_60": "31 to 60 days late",
  "61_90": "61 to 90 days late",
  over_90: "Over 90 days late",
};

/** The aging bucket of an open invoice on a date. */
export function agingBucket(dueDate: string, today: string): AgingBucket {
  const late = daysBetween(dueDate, today);
  if (late <= 0) return "current";
  if (late <= 30) return "1_30";
  if (late <= 60) return "31_60";
  if (late <= 90) return "61_90";
  return "over_90";
}
