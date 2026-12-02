// Pure helpers for the Expenses screens: the week or month shown, money typed and shown, unit
// categories (units x price), a receipt photo's downscaled size, an expense's lock state and a
// project's expense totals. No React and no server code, so the tests run them directly.

import { addMonths, monthEndOf, monthOf, weekStartOf } from "@/domain/reports/dates";
import { addDays, isIsoDate } from "@/domain/zoned";

export type Period = "week" | "month";

/** The first and last day of the week or month that contains date. */
export function periodRange(period: Period, date: string, weekStartsOn: 0 | 1): { from: string; to: string } {
  if (period === "month") {
    const from = monthOf(date);
    return { from, to: monthEndOf(from) };
  }
  const from = weekStartOf(date, weekStartsOn);
  return { from, to: addDays(from, 6) };
}

/** The first day of the period n periods after the one that contains date. */
export function stepPeriod(period: Period, date: string, n: number, weekStartsOn: 0 | 1): string {
  if (period === "month") return addMonths(date, n);
  return addDays(weekStartOf(date, weekStartsOn), 7 * n);
}

function utc(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}

function md(date: string): string {
  return utc(date).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
}

/** "November 2026", or a week as "Nov 30 to Dec 6, 2026". */
export function periodLabel(period: Period, from: string, to: string): string {
  if (period === "month") return utc(from).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", year: "numeric" });
  if (from.slice(0, 4) !== to.slice(0, 4)) return `${md(from)}, ${from.slice(0, 4)} to ${md(to)}, ${to.slice(0, 4)}`;
  if (from.slice(0, 7) === to.slice(0, 7)) return `${md(from)} to ${Number(to.slice(8))}, ${to.slice(0, 4)}`;
  return `${md(from)} to ${md(to)}, ${to.slice(0, 4)}`;
}

/** "Tue, Nov 4". */
export function shortDate(date: string): string {
  return utc(date).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
}

/** Typed dollars as cents: "12", "$1,204.50" and "0.5" read; anything else is null. */
export function parseMoney(text: string): number | null {
  const t = text.trim().replace(/^\$/, "").replace(/,/g, "");
  if (!/^\d+(\.\d{0,2})?$|^\.\d{1,2}$/.test(t)) return null;
  const cents = Math.round(Number(t) * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}

/** Typed units: a number of at least 0 with up to two decimals, or null. */
export function parseUnits(text: string): number | null {
  const t = text.trim().replace(/,/g, "");
  if (!/^\d+(\.\d{0,2})?$|^\.\d{1,2}$/.test(t)) return null;
  const n = Math.round(Number(t) * 100) / 100;
  return n <= 1_000_000 ? n : null;
}

/** Cents as dollars with cents: 2975 is "$29.75", 123456 is "$1,234.56". */
export function dollars(cents: number): string {
  const text = `$${(Math.abs(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return cents < 0 ? `-${text}` : text;
}

/** A unit price, which may hold fractions of a cent: 70 is "$0.70", 72.5 is "$0.725". */
export function unitPrice(cents: number): string {
  const whole = Math.round(cents * 100) / 100;
  const digits = Number.isInteger(whole) ? 2 : Number.isInteger(whole * 10) ? 3 : 4;
  return `$${(whole / 100).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/** The amount of a unit expense, as the database rounds it. */
export function unitAmountCents(units: number, priceCents: number): number {
  return Math.round(units * priceCents);
}

/** "mile" as "miles". */
export function unitPlural(unit: string): string {
  return /s$/.test(unit) ? unit : `${unit}s`;
}

/** "42.5 miles", "1 mile". */
export function unitText(units: number, unit: string): string {
  const n = units.toLocaleString("en-US", { maximumFractionDigits: 2 });
  return `${n} ${units === 1 ? unit : unitPlural(unit)}`;
}

/** The size a photo is drawn at so its longest edge is at most maxEdge; never larger than it was. */
export function scaledSize(width: number, height: number, maxEdge = 2400): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxEdge || longest <= 0) return { width, height };
  const k = maxEdge / longest;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

export const RECEIPT_ACCEPT = "image/png,image/jpeg,image/webp,image/gif,application/pdf";
export const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;
export const DOWNSCALE_OVER_BYTES = 1.5 * 1024 * 1024;

/** A photo over 1.5 MB is redrawn smaller before upload; PDFs and GIFs go as they are. */
export function shouldDownscale(type: string, size: number): boolean {
  return (type === "image/jpeg" || type === "image/png" || type === "image/webp") && size > DOWNSCALE_OVER_BYTES;
}

export type ExpenseLock = { kind: "closed" } | { kind: "invoice"; number: string; invoiceId: string | null } | null;

/**
 * Why an expense cannot change: its month is closed, or it is on an invoice that is not a draft.
 * invoiceId is set only when the viewer may open the invoice.
 */
export function expenseLock(
  row: { spent_date: string; invoice_id: string | null; invoice_number: string | null; invoice_state: string | null; invoice_readable: boolean },
  closedMonths: ReadonlySet<string>,
): ExpenseLock {
  if (row.invoice_number && row.invoice_state && row.invoice_state !== "draft") {
    return { kind: "invoice", number: row.invoice_number, invoiceId: row.invoice_readable ? row.invoice_id : null };
  }
  if (isIsoDate(row.spent_date) && closedMonths.has(monthOf(row.spent_date))) return { kind: "closed" };
  return null;
}

/** A project's expense figures for its page: this month, to date and the billable part. */
export function projectExpenseTotals(rows: { spent_date: string; amount_cents: number; billable: boolean }[], today: string) {
  const month = monthOf(today);
  let monthCents = 0;
  let monthCount = 0;
  let toDateCents = 0;
  let billableCents = 0;
  for (const r of rows) {
    if (r.spent_date > today) continue;
    toDateCents += r.amount_cents;
    if (r.billable) billableCents += r.amount_cents;
    if (r.spent_date >= month) {
      monthCents += r.amount_cents;
      monthCount += 1;
    }
  }
  return { monthCents, monthCount, toDateCents, toDateCount: rows.filter((r) => r.spent_date <= today).length, billableCents };
}
