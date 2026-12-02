// Parsing and formatting for the Harvest-compatible API: integer ids, booleans, dates, ISO 8601
// date-times, times of day like "9:30am", hours, and bodies sent as JSON or as form fields. Every
// parser bounds its input and returns a plain message for a 422.

import { blank } from "./errors";

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
const no = (error: string): Parsed<never> => ({ ok: false, error });

/** A positive integer id as Harvest clients send it (a JSON number or a numeric string). */
export function parseId(value: unknown, what: string): Parsed<number> {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d{1,15}$/.test(value.trim()) ? Number(value.trim()) : NaN;
  if (!Number.isSafeInteger(n) || n < 1) return no(`${what} must be a positive integer`);
  return ok(n);
}

/** true, false, "true", "false", "1", "0", 1 or 0. */
export function parseBool(value: unknown, what: string): Parsed<boolean> {
  if (value === true || value === "true" || value === "1" || value === 1) return ok(true);
  if (value === false || value === "false" || value === "0" || value === 0) return ok(false);
  return no(`${what} must be true or false`);
}

/** A real calendar date: YYYY-MM-DD, or YYYYMMDD as Harvest's report examples write it. */
export function parseDate(value: unknown, what: string): Parsed<string> {
  if (typeof value !== "string") return no(`${what} must be a date like 2026-11-30`);
  const v = value.trim();
  const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(v);
  if (!m) return no(`${what} must be a date like 2026-11-30`);
  const iso = `${m[1]}-${m[2]}-${m[3]}`;
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) return no(`${what} must be a real date`);
  if (Number(m[1]) < 1900 || Number(m[1]) > 2200) return no(`${what} must be between 1900 and 2200`);
  return ok(iso);
}

/** An ISO 8601 date-time with a zone, such as 2026-11-30T14:00:00Z. A date alone means its start in UTC. */
export function parseDateTime(value: unknown, what: string): Parsed<string> {
  if (typeof value !== "string" || value.length > 40) return no(`${what} must be an ISO 8601 date-time like 2026-11-30T14:00:00Z`);
  const v = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const d = parseDate(v, what);
    return d.ok ? ok(`${d.value}T00:00:00.000Z`) : d;
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})$/.test(v)) {
    return no(`${what} must be an ISO 8601 date-time like 2026-11-30T14:00:00Z`);
  }
  const t = Date.parse(v);
  if (Number.isNaN(t)) return no(`${what} must be a real date-time`);
  return ok(new Date(t).toISOString());
}

/**
 * A time of day as Harvest accepts it: "9:30am", "9am", "2:15 PM", "14:15" or "14:15:00".
 * Returns minutes after midnight.
 */
export function parseTimeOfDay(value: unknown, what: string): Parsed<number> {
  if (typeof value !== "string" || value.length > 12) return no(`${what} must be a time like 9:30am or 14:30`);
  const v = value.trim().toLowerCase().replace(/\s+/g, "");
  const m = /^(\d{1,2})(?::(\d{2}))?(?::\d{2})?(am|pm)?$/.exec(v);
  if (!m) return no(`${what} must be a time like 9:30am or 14:30`);
  let h = Number(m[1]);
  const min = m[2] === undefined ? 0 : Number(m[2]);
  if (min > 59) return no(`${what} must be a real time`);
  if (m[3]) {
    if (h < 1 || h > 12) return no(`${what} must be a real time`);
    if (m[3] === "am" && h === 12) h = 0;
    if (m[3] === "pm" && h !== 12) h += 12;
  } else if (h > 23 || m[2] === undefined) {
    return no(`${what} must be a time like 9:30am or 14:30`);
  }
  return ok(h * 60 + min);
}

/** Minutes after midnight as "9:30am", the 12h clock the company object reports. */
export function formatTimeOfDay(minutes: number): string {
  const h = Math.floor(minutes / 60) % 24;
  const m = minutes % 60;
  const suffix = h < 12 ? "am" : "pm";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, "0")}${suffix}`;
}

/** Hours as a decimal (1.5) or as hours and minutes ("1:30"); returns whole minutes, 1 to maxMinutes. */
export function parseHours(value: unknown, what: string, maxMinutes = 1440): Parsed<number> {
  let hours: number;
  if (typeof value === "number") hours = value;
  else if (typeof value === "string" && /^\d{1,2}:\d{2}$/.test(value.trim())) {
    const [h, m] = value.trim().split(":").map(Number);
    if (m > 59) return no(`${what} must be a number of hours like 1.5`);
    hours = h + m / 60;
  } else if (typeof value === "string" && /^\d{1,4}(\.\d{1,6})?$/.test(value.trim())) hours = Number(value.trim());
  else return no(`${what} must be a number of hours like 1.5`);
  if (!Number.isFinite(hours) || hours < 0) return no(`${what} must be a number of hours like 1.5`);
  const minutes = Math.round(hours * 60);
  if (minutes < 1) return no(`${what} must be at least one minute`);
  if (minutes > maxMinutes) return no(`${what} must be at most ${maxMinutes / 60} hours`);
  return ok(minutes);
}

/** A dollar amount (a number or a numeric string), 0 to 10 million, as cents. */
export function parseMoney(value: unknown, what: string): Parsed<number> {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d{1,9}(\.\d{1,2})?$/.test(value.trim()) ? Number(value.trim()) : NaN;
  if (!Number.isFinite(n) || n < 0 || n > 10_000_000) return no(`${what} must be an amount from 0 to 10000000`);
  return ok(Math.round(n * 100));
}

export function parseString(value: unknown, what: string, max: number, opts: { allowEmpty?: boolean } = {}): Parsed<string> {
  // An absent or empty required string gets Harvest's wording: "Name can't be blank".
  if ((value === undefined || value === null) && !opts.allowEmpty) return no(blank([what]));
  if (typeof value !== "string") return no(`${what} must be a string`);
  const v = value.trim();
  if (!opts.allowEmpty && v === "") return no(blank([what]));
  if (v.length > max) return no(`${what} is too long (maximum is ${max} characters)`);
  return ok(v);
}

export function parseIdList(value: unknown, what: string, max = 500): Parsed<number[]> {
  if (!Array.isArray(value)) return no(`${what} must be an array of integers`);
  if (value.length > max) return no(`${what} may hold at most ${max} ids`);
  const out: number[] = [];
  for (const v of value) {
    const id = parseId(v, what);
    if (!id.ok) return id;
    out.push(id.value);
  }
  return ok([...new Set(out)]);
}

export const BODY_MAX_BYTES = 256 * 1024;

/**
 * The request body as an object: JSON, or form fields (application/x-www-form-urlencoded or
 * multipart/form-data), where a field named "external_reference[id]" becomes a nested object and
 * "user_ids[]" a list, as Harvest's form encoding writes them.
 */
export function bodyFromText(text: string, contentType: string | null): Parsed<Record<string, unknown>> {
  if (text.length > BODY_MAX_BYTES) return no("The body is over 256 KB");
  if (text.trim() === "") return ok({});
  const type = (contentType ?? "").toLowerCase();
  if (type.includes("application/x-www-form-urlencoded")) return ok(fromForm(new URLSearchParams(text)));
  try {
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return no("The body must be a JSON object");
    return ok(parsed as Record<string, unknown>);
  } catch {
    return no("The body is not valid JSON");
  }
}

export function fromForm(entries: Iterable<[string, string]>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  let n = 0;
  for (const [rawKey, value] of entries) {
    if (++n > 500) break;
    const key = rawKey.slice(0, 100);
    const list = /^([a-z_]+)\[\]$/.exec(key);
    const nested = /^([a-z_]+)\[([a-z_]+)\]$/.exec(key);
    if (list) {
      const arr = Array.isArray(out[list[1]]) ? (out[list[1]] as unknown[]) : [];
      arr.push(value);
      out[list[1]] = arr;
    } else if (nested) {
      const obj = (out[nested[1]] && typeof out[nested[1]] === "object" && !Array.isArray(out[nested[1]]) ? out[nested[1]] : {}) as Record<string, unknown>;
      obj[nested[2]] = value;
      out[nested[1]] = obj;
    } else {
      out[key] = value;
    }
  }
  return out;
}

/** Hours from minutes, to two decimals. */
export const hoursOf = (minutes: number) => Math.round((minutes / 60) * 100) / 100;
/** Dollars from cents, or null. */
export const dollarsOf = (cents: number | null | undefined) => (cents === null || cents === undefined ? null : Math.round(Number(cents)) / 100);

// Query filters, read as Harvest reads them (compared side by side on 2026-12-01): a boolean filter
// other than true or false is ignored; an id filter that is not an integer matches nothing; a date
// may be sent as a date-time, whose date is used.

/** true or false; any other value (1, 0, yes) means the filter is not applied. */
export function queryBool(value: string | null): boolean | null {
  if (value === null) return null;
  const v = value.trim().toLowerCase();
  return v === "true" ? true : v === "false" ? false : null;
}

/** A date filter: YYYY-MM-DD, YYYYMMDD, or an ISO 8601 date-time whose date is used. */
export function queryDate(value: string): Parsed<string> {
  const v = value.trim();
  const m = /^(\d{4}-\d{2}-\d{2})T[\d:.]+(Z|[+-]\d{2}:?\d{2})?$/.exec(v);
  return parseDate(m ? m[1] : v, "date");
}
