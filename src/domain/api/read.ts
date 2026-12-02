// The read API's parameters and answers (docs/setup/API.md, src/server/api/read.ts). Pure
// functions: parsing and checking the query string, and turning database rows into the JSON
// fields the API exposes. Nothing here reads the database.

import { dayCount } from "../reports/dates";
import { amountCents, centsFromCentMinutes, int, intOrNull } from "../reports/numbers";
import type { RetainerReportRow } from "../reports/retainers";

export const READ_RESOURCES = ["time-entries", "hours", "retainers", "projects-budget", "clients", "projects", "people"] as const;
export type ReadResource = (typeof READ_RESOURCES)[number];

/** The scope every read needs; rates:read and people:read add fields. */
export const READ_SCOPE = "reports:read";
export const RATES_SCOPE = "rates:read";
export const PEOPLE_SCOPE = "people:read";

export const DEFAULT_PER_PAGE = 100;
export const MAX_PER_PAGE = 500;
/** The longest date range one request may cover: two years. */
export const MAX_RANGE_DAYS = 731;
export const HOURS_GROUPS = ["client", "project", "person", "task"] as const;
export type HoursGroup = (typeof HOURS_GROUPS)[number];

/** What a token may see beyond reports:read. */
export type Grants = { rates: boolean; people: boolean };

export function grantsOf(scopes: readonly string[]): Grants {
  return { rates: scopes.includes(RATES_SCOPE), people: scopes.includes(PEOPLE_SCOPE) };
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
const fail = (error: string): Parsed<never> => ({ ok: false, error });

const ALLOWED: Record<ReadResource, readonly string[]> = {
  "time-entries": ["from", "to", "client", "project", "person", "billable", "page", "per_page"],
  hours: ["from", "to", "group", "then", "client", "project", "person", "billable", "page", "per_page"],
  retainers: ["month", "page", "per_page"],
  "projects-budget": ["page", "per_page"],
  clients: ["page", "per_page"],
  projects: ["page", "per_page"],
  people: ["page", "per_page"],
};

/** A refusal for a query parameter the resource does not take, or null. */
export function unknownParam(resource: ReadResource, params: URLSearchParams): string | null {
  for (const key of params.keys()) {
    if (!ALLOWED[resource].includes(key)) {
      return `Unknown parameter "${key.slice(0, 40)}". ${resource} takes: ${ALLOWED[resource].join(", ")}.`;
    }
  }
  return null;
}

/** The one value of a parameter that may appear once, or an error when it appears more often. */
function single(params: URLSearchParams, name: string): Parsed<string | null> {
  const all = params.getAll(name);
  if (all.length > 1) return fail(`Send "${name}" once.`);
  return ok(all.length ? all[0] : null);
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function realDate(value: string): boolean {
  if (!DATE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function parseRange(params: URLSearchParams): Parsed<{ from: string; to: string }> {
  const from = single(params, "from");
  const to = single(params, "to");
  if (!from.ok) return from;
  if (!to.ok) return to;
  if (!from.value || !to.value) return fail('Send "from" and "to" as YYYY-MM-DD.');
  if (!realDate(from.value)) return fail('"from" is not a real date. Use YYYY-MM-DD.');
  if (!realDate(to.value)) return fail('"to" is not a real date. Use YYYY-MM-DD.');
  if (to.value < from.value) return fail('"to" is before "from".');
  if (dayCount(from.value, to.value) > MAX_RANGE_DAYS) return fail(`The date range is longer than ${MAX_RANGE_DAYS} days. Send several requests.`);
  return ok({ from: from.value, to: to.value });
}

export function parsePage(params: URLSearchParams): Parsed<{ page: number; perPage: number }> {
  const page = single(params, "page");
  const per = single(params, "per_page");
  if (!page.ok) return page;
  if (!per.ok) return per;
  const p = page.value === null ? 1 : Number(page.value);
  const n = per.value === null ? DEFAULT_PER_PAGE : Number(per.value);
  if (!Number.isInteger(p) || p < 1 || p > 1_000_000 || (page.value !== null && !/^\d+$/.test(page.value))) return fail('"page" is a whole number from 1.');
  if (!Number.isInteger(n) || n < 1 || n > MAX_PER_PAGE || (per.value !== null && !/^\d+$/.test(per.value))) {
    return fail(`"per_page" is a whole number from 1 to ${MAX_PER_PAGE}.`);
  }
  return ok({ page: p, perPage: n });
}

export function parseBillable(params: URLSearchParams): Parsed<boolean | null> {
  const b = single(params, "billable");
  if (!b.ok) return b;
  if (b.value === null) return ok(null);
  if (b.value === "true") return ok(true);
  if (b.value === "false") return ok(false);
  return fail('"billable" is true or false.');
}

export function parseMonth(params: URLSearchParams): Parsed<string> {
  const m = single(params, "month");
  if (!m.ok) return m;
  if (!m.value) return fail('Send "month" as YYYY-MM.');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m.value)) return fail('"month" is not a month. Use YYYY-MM.');
  return ok(`${m.value}-01`);
}

export function parseGroups(params: URLSearchParams): Parsed<{ group: HoursGroup; then: HoursGroup | null }> {
  const g = single(params, "group");
  const t = single(params, "then");
  if (!g.ok) return g;
  if (!t.ok) return t;
  const isGroup = (v: string): v is HoursGroup => (HOURS_GROUPS as readonly string[]).includes(v);
  if (!g.value || !isGroup(g.value)) return fail(`"group" is one of ${HOURS_GROUPS.join(", ")}.`);
  if (t.value === null) return ok({ group: g.value, then: null });
  if (!isGroup(t.value)) return fail(`"then" is one of ${HOURS_GROUPS.join(", ")}.`);
  if (t.value === g.value) return fail('"then" must differ from "group".');
  return ok({ group: g.value, then: t.value });
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: string) => ID.test(v);

/** Up to 50 values of a filter that may repeat (client=A&client=B). */
export function listParam(params: URLSearchParams, name: string): Parsed<string[]> {
  const all = params.getAll(name).map((v) => v.trim());
  if (all.length > 50) return fail(`Send at most 50 values of "${name}".`);
  if (all.some((v) => v.length === 0 || v.length > 200)) return fail(`A "${name}" value is empty or longer than 200 characters.`);
  return ok(all);
}

type Named = { id: string; name: string };

/**
 * The ids that a filter's values name: an id, or a name compared without case (several projects
 * can share a name). A value that names nothing is an error, so a typo is not read as "no hours".
 */
export function resolveNames(values: string[], rows: Named[], what: string, extra?: (v: string) => string[]): Parsed<string[] | null> {
  if (values.length === 0) return ok(null);
  const out = new Set<string>();
  for (const v of values) {
    if (isUuid(v)) {
      const row = rows.find((r) => r.id.toLowerCase() === v.toLowerCase());
      if (!row) return fail(`No ${what} has the id "${v}".`);
      out.add(row.id);
      continue;
    }
    const lower = v.toLowerCase();
    const found = rows.filter((r) => r.name.toLowerCase() === lower).map((r) => r.id);
    const more = extra ? extra(v) : [];
    if (found.length + more.length === 0) return fail(`No ${what} is named "${v.slice(0, 200)}".`);
    for (const id of [...found, ...more]) out.add(id);
  }
  return ok([...out]);
}

/** Hours from minutes, rounded to 2 decimals. */
export function hoursOf(minutes: number): number {
  return Math.round((minutes / 60) * 100) / 100;
}

export type PersonRow = { id: string; name: string; email: string; role: string; weekly_capacity_minutes: number; tracks_time: boolean; archived: boolean };

/** The name the API shows for a person: their name; without one, their email with people:read. */
export function personLabel(name: string | null | undefined, email: string | null | undefined, grants: Grants): string {
  const n = (name ?? "").trim();
  if (n) return n;
  return grants.people && email ? email : "Unnamed person";
}

export type EntrySql = {
  id: string;
  entry_date: string;
  client_id: string;
  client_name: string;
  project_id: string;
  project_name: string;
  task_id: string;
  task_name: string;
  task_group_name: string | null;
  member_id: string;
  member_own_name: string;
  member_email: string;
  minutes: number;
  billable: boolean;
  note: string;
  source: string;
  asana_task_gid: string | null;
  asana_task_name: string | null;
  billable_rate_cents: number | null;
  total_count: number;
  total_minutes: number;
};

export function entryJson(r: EntrySql, grants: Grants): Record<string, unknown> {
  const minutes = int(r.minutes);
  const out: Record<string, unknown> = {
    id: r.id,
    date: String(r.entry_date).slice(0, 10),
    client_id: r.client_id,
    client: r.client_name,
    project_id: r.project_id,
    project: r.project_name,
    task_id: r.task_id,
    task: r.task_name,
    task_group: r.task_group_name ?? null,
    person_id: r.member_id,
    person: personLabel(r.member_own_name, r.member_email, grants),
    hours: hoursOf(minutes),
    minutes,
    billable: r.billable,
    note: r.note ?? "",
    source: r.source,
    asana_task_gid: r.asana_task_gid ?? null,
    asana_task: r.asana_task_name ?? null,
  };
  if (grants.rates) {
    const rate = intOrNull(r.billable_rate_cents) ?? 0;
    out.billable_rate_cents = rate;
    out.billable_amount_cents = amountCents(minutes, rate);
  }
  return out;
}

export type GroupSql = {
  key1: string;
  label1: string;
  key2: string | null;
  label2: string | null;
  minutes: number;
  billable_minutes: number;
  billable_cent_minutes: number | null;
  entries: number;
};

/**
 * One row of grouped hours: the id and name of each grouping (client_id and client, and so on),
 * hours, billable hours, minutes, billable minutes and entries; the billable amount with rates:read.
 * label of a person comes from relabel, which applies personLabel.
 */
export function groupJson(
  r: GroupSql,
  group: HoursGroup,
  then: HoursGroup | null,
  grants: Grants,
  relabel: (group: HoursGroup, key: string, label: string) => string,
): Record<string, unknown> {
  const minutes = int(r.minutes);
  const billable = int(r.billable_minutes);
  const out: Record<string, unknown> = {
    [`${group}_id`]: r.key1,
    [group]: relabel(group, r.key1, r.label1),
  };
  if (then) {
    out[`${then}_id`] = r.key2;
    out[then] = relabel(then, r.key2 ?? "", r.label2 ?? "");
  }
  out.hours = hoursOf(minutes);
  out.billable_hours = hoursOf(billable);
  out.minutes = minutes;
  out.billable_minutes = billable;
  out.entries = int(r.entries);
  if (grants.rates) out.billable_amount_cents = centsFromCentMinutes(int(r.billable_cent_minutes));
  return out;
}

/** A retainer row of the Retainers report, without cost, margin or AI usage; fees with rates:read. */
export function retainerJson(r: RetainerReportRow, month: string, grants: Grants): Record<string, unknown> {
  const out: Record<string, unknown> = {
    client_id: r.clientId,
    client: r.clientName,
    project_id: r.projectId,
    project: r.projectName,
    month: month.slice(0, 7),
    allotted_hours: hoursOf(r.allottedMinutes),
    base_hours: hoursOf(r.baseMinutes),
    carried_in_hours: hoursOf(r.carriedInMinutes),
    rollover_months: r.rolloverMonths,
    hours_used: hoursOf(r.usedMinutes),
    billable_hours_used: hoursOf(r.billableMinutes),
    projected_hours: r.projectedMinutes === null ? null : hoursOf(r.projectedMinutes),
    status: r.status,
  };
  if (grants.rates) {
    out.fee_cents = r.monthlyFeeCents;
    out.fee_source = r.feeSource;
    out.fee_per_hour_cents = r.effectiveHourlyRateCents;
  }
  return out;
}

/** One page of a list, with the next page number or null. */
export function pageOf<T>(rows: T[], page: number, perPage: number): { data: T[]; page: number; per_page: number; total: number; next_page: number | null } {
  const start = (page - 1) * perPage;
  return {
    data: rows.slice(start, start + perPage),
    page,
    per_page: perPage,
    total: rows.length,
    next_page: start + perPage < rows.length ? page + 1 : null,
  };
}
