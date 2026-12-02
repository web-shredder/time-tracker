// GET /api/w/<slug>/v1/<resource>: the read API for workspace API tokens (docs/setup/API.md).
//
// How a token maps to data. A token is a service identity: no person is signed in, so the
// row-level security of a person's session cannot decide what it reads. Instead:
//   1. public.api_token_authenticate (service role only) returns the token's workspace and scopes
//      while the token is not revoked and its creator is an active owner or admin. The slug in the
//      path must be that workspace's; otherwise the answer is the same 401 as for an unknown token.
//   2. Every read is a public.api_* function (migration 0047), callable by the service role only,
//      called with that workspace id and no other. Those functions return fixed columns: entries,
//      grouped minutes, retainer months, billed amounts, clients, projects and people. None returns
//      a cost rate, a cost, a margin, calendar data, assistant data or API tokens.
//   3. This file drops billable rates, amounts and fees unless the token has rates:read, and
//      emails unless it has people:read.
// A workspace scheduled for deletion still reads (it is read-only, not gone).
//
// The reads come in through ReadDeps, so the tests run this handler against the in-memory
// database; src/server/api/service.ts gives the service-role implementation.

import { createHash } from "node:crypto";
import {
  entryJson,
  grantsOf,
  groupJson,
  listParam,
  pageOf,
  parseBillable,
  parseGroups,
  parseMonth,
  parsePage,
  parseRange,
  personLabel,
  READ_RESOURCES,
  READ_SCOPE,
  resolveNames,
  retainerJson,
  unknownParam,
  type EntrySql,
  type Grants,
  type GroupSql,
  type HoursGroup,
  type PersonRow,
  type ReadResource,
} from "@/domain/api/read";
import { monthEndOf } from "@/domain/reports/dates";
import { buildRetainersReport, historyStart, type RetainerMonthSql } from "@/domain/reports/retainers";
import { buildProjectsReport, PROJECT_STATUS_WORDS, type ProjectBudgetSql, type ProjectReportRow } from "@/domain/reports/projects";
import { billingLookup } from "@/domain/reports/revenue";
import { todayIn } from "@/domain/week";
import { createRateLimiter, type RateLimiter } from "../assistant/rate-limit";

export const READ_REQUESTS_PER_MINUTE = 120;
const defaultLimiter = createRateLimiter(READ_REQUESTS_PER_MINUTE, 60_000);

export type TokenRow = { token_id: string; workspace_id: string; slug: string; scopes: string[]; created_by: string | null; read_only: boolean };

export type ReadDeps = {
  /** public.api_token_authenticate for the token's SHA-256 hash. */
  authenticate(hash: string): Promise<TokenRow | null>;
  /** Every row of a public.api_* function. */
  rpc<T>(fn: string, args: Record<string, unknown>): Promise<T[]>;
  /** The workspace's time zone. */
  timezone(workspaceId: string): Promise<string>;
  limiter?: RateLimiter;
  /** Today's date in a time zone; tests fix it. */
  today?: (timezone: string) => string;
};

export type ApiResult = { status: number; body: unknown; headers?: Record<string, string> };

const err = (status: number, error: string, headers?: Record<string, string>): ApiResult => ({ status, body: { error }, headers });

const hash = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

function bearer(header: string | null): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(tt_[A-Za-z0-9_-]{20,100})\s*$/.exec(header);
  return match ? match[1] : null;
}

type Ctx = { deps: ReadDeps; ws: string; grants: Grants; params: URLSearchParams };

type ClientRow = { id: string; name: string; parent_id: string | null; archived: boolean };
type ProjectRow = {
  id: string;
  name: string;
  client_id: string;
  client_name: string;
  type: string;
  starts_on: string | null;
  ends_on: string | null;
  budget_minutes: number | null;
  budget_cents: number | null;
  archived: boolean;
};

/** The client, project and person filters as id lists (null when absent), or a refusal. */
async function entryFilters(c: Ctx): Promise<{ ok: true; clientIds: string[] | null; projectIds: string[] | null; memberIds: string[] | null; billable: boolean | null } | { ok: false; error: string }> {
  const clients = listParam(c.params, "client");
  if (!clients.ok) return clients;
  const projects = listParam(c.params, "project");
  if (!projects.ok) return projects;
  const people = listParam(c.params, "person");
  if (!people.ok) return people;
  const billable = parseBillable(c.params);
  if (!billable.ok) return billable;
  let clientIds: string[] | null = null;
  let projectIds: string[] | null = null;
  let memberIds: string[] | null = null;
  if (clients.value.length) {
    const r = resolveNames(clients.value, await c.deps.rpc<ClientRow>("api_clients", { p_ws: c.ws }), "client");
    if (!r.ok) return r;
    clientIds = r.value;
  }
  if (projects.value.length) {
    const r = resolveNames(projects.value, await c.deps.rpc<ProjectRow>("api_projects", { p_ws: c.ws }), "project");
    if (!r.ok) return r;
    projectIds = r.value;
  }
  if (people.value.length) {
    const rows = await c.deps.rpc<PersonRow>("api_people", { p_ws: c.ws });
    // An email names a person only for a token that may read emails.
    const byEmail = (v: string) => (c.grants.people ? rows.filter((p) => p.email.toLowerCase() === v.toLowerCase()).map((p) => p.id) : []);
    const r = resolveNames(people.value, rows.map((p) => ({ id: p.id, name: p.name })), "person", byEmail);
    if (!r.ok) return r;
    memberIds = r.value;
  }
  return { ok: true, clientIds, projectIds, memberIds, billable: billable.value };
}

async function timeEntries(c: Ctx): Promise<ApiResult> {
  const range = parseRange(c.params);
  if (!range.ok) return err(400, range.error);
  const page = parsePage(c.params);
  if (!page.ok) return err(400, page.error);
  const f = await entryFilters(c);
  if (!f.ok) return err(400, f.error);
  const { page: p, perPage } = page.value;
  const rows = await c.deps.rpc<EntrySql>("api_time_entries", {
    p_ws: c.ws,
    p_from: range.value.from,
    p_to: range.value.to,
    p_client_ids: f.clientIds,
    p_project_ids: f.projectIds,
    p_member_ids: f.memberIds,
    p_billable: f.billable,
    p_limit: perPage,
    p_offset: (p - 1) * perPage,
  });
  // total_count covers every matching entry; a page past the end has no rows to read it from.
  const total = rows.length ? Number(rows[0].total_count) : await countEntries(c, range.value, f);
  return {
    status: 200,
    body: {
      data: rows.map((r) => entryJson(r, c.grants)),
      page: p,
      per_page: perPage,
      total,
      next_page: p * perPage < total ? p + 1 : null,
    },
  };
}

async function countEntries(c: Ctx, range: { from: string; to: string }, f: { clientIds: string[] | null; projectIds: string[] | null; memberIds: string[] | null; billable: boolean | null }): Promise<number> {
  const first = await c.deps.rpc<EntrySql>("api_time_entries", {
    p_ws: c.ws,
    p_from: range.from,
    p_to: range.to,
    p_client_ids: f.clientIds,
    p_project_ids: f.projectIds,
    p_member_ids: f.memberIds,
    p_billable: f.billable,
    p_limit: 1,
    p_offset: 0,
  });
  return first.length ? Number(first[0].total_count) : 0;
}

async function hours(c: Ctx): Promise<ApiResult> {
  const range = parseRange(c.params);
  if (!range.ok) return err(400, range.error);
  const groups = parseGroups(c.params);
  if (!groups.ok) return err(400, groups.error);
  const page = parsePage(c.params);
  if (!page.ok) return err(400, page.error);
  const f = await entryFilters(c);
  if (!f.ok) return err(400, f.error);
  const { group, then } = groups.value;
  const rows = await c.deps.rpc<GroupSql>("api_time_groups", {
    p_ws: c.ws,
    p_from: range.value.from,
    p_to: range.value.to,
    p_group1: group,
    p_group2: then,
    p_client_ids: f.clientIds,
    p_project_ids: f.projectIds,
    p_member_ids: f.memberIds,
    p_billable: f.billable,
  });
  const relabel = await personRelabel(c, group === "person" || then === "person");
  const all = rows.map((r) => groupJson(r, group, then, c.grants, relabel));
  const minutes = rows.reduce((s, r) => s + Number(r.minutes), 0);
  const billableMinutes = rows.reduce((s, r) => s + Number(r.billable_minutes), 0);
  const entries = rows.reduce((s, r) => s + Number(r.entries), 0);
  return {
    status: 200,
    body: {
      ...pageOf(all, page.value.page, page.value.perPage),
      totals: {
        hours: Math.round((minutes / 60) * 100) / 100,
        billable_hours: Math.round((billableMinutes / 60) * 100) / 100,
        minutes,
        billable_minutes: billableMinutes,
        entries,
      },
    },
  };
}

/**
 * The person label for grouped rows. The SQL label of a person without a name is their email; it
 * is replaced by personLabel, which shows the email only with people:read.
 */
async function personRelabel(c: Ctx, needed: boolean): Promise<(group: HoursGroup, key: string, label: string) => string> {
  if (!needed) return (_g, _k, label) => label;
  const people = new Map((await c.deps.rpc<PersonRow>("api_people", { p_ws: c.ws })).map((p) => [p.id, p]));
  return (g, key, label) => {
    if (g !== "person") return label;
    const p = people.get(key);
    // Not listed: a removed person, whose row is named "Removed person".
    if (!p) return label;
    return personLabel(p.name, p.email, c.grants);
  };
}

async function retainers(c: Ctx): Promise<ApiResult> {
  const month = parseMonth(c.params);
  if (!month.ok) return err(400, month.error);
  const page = parsePage(c.params);
  if (!page.ok) return err(400, page.error);
  const first = month.value;
  const from = historyStart(first);
  const to = monthEndOf(first);
  type ApiRetainerMonth = Omit<RetainerMonthSql, "cost_cent_minutes">;
  type BillingSql = { project_id: string; month: string; amount_cents: number };
  const [rows, billings, timezone] = await Promise.all([
    c.deps.rpc<ApiRetainerMonth>("api_retainer_months", { p_ws: c.ws, p_from: from, p_to: to }),
    c.deps.rpc<BillingSql>("api_project_billings", { p_ws: c.ws, p_from: from, p_to: to }),
    c.deps.timezone(c.ws),
  ]);
  const today = (c.deps.today ?? todayIn)(timezone);
  const report = buildRetainersReport(
    rows.map((r) => ({ ...r, month: String(r.month).slice(0, 10), terms_from: String(r.terms_from).slice(0, 10), cost_cent_minutes: null })),
    first,
    today,
    billingLookup(billings.map((b) => ({ projectId: b.project_id, month: String(b.month).slice(0, 10), amountCents: Number(b.amount_cents) }))),
    [],
    false,
  );
  const data = report.rows.map((r) => retainerJson(r, first, c.grants));
  return { status: 200, body: pageOf(data, page.value.page, page.value.perPage) };
}

const hoursOf = (minutes: number | null) => (minutes === null ? null : Math.round((minutes / 60) * 100) / 100);
const shareOf = (share: number | null) => (share === null ? null : Math.round(share * 1000) / 1000);

/**
 * One project's budget row. Hours, dates, shares, projection and status for every token; the fee
 * or cap, fee to date and its source, and fee per hour only with rates:read. Cost and margin are
 * never in the row: api_project_budgets returns no cost.
 */
export function projectBudgetJson(r: ProjectReportRow, grants: Grants): Record<string, unknown> {
  const out: Record<string, unknown> = {
    project_id: r.projectId,
    project: r.projectName,
    client_id: r.clientId,
    client: r.clientName,
    type: r.type,
    status: r.status,
    status_label: PROJECT_STATUS_WORDS[r.status],
    hours_used: hoursOf(r.usedMinutes),
    billable_hours: hoursOf(r.billableMinutes),
    budget_hours: hoursOf(r.budgetMinutes),
    budget_source: r.budgetSource,
    remaining_hours: hoursOf(r.remainingMinutes),
    budget_used_share: shareOf(r.budgetShare),
    schedule_elapsed_share: shareOf(r.scheduleShare),
    projected_hours_at_end: r.projection ? hoursOf(r.projection.minutes) : null,
    projection_method: r.projection?.method ?? null,
    starts_on: r.startsOn,
    ends_on: r.endsOn,
    first_entry_on: r.firstEntryOn,
    last_entry_on: r.lastEntryOn,
  };
  if (grants.rates) {
    out.fee_cents = r.feeCents;
    out.fee_kind = r.type === "hourly" ? "cap" : "total_fee";
    out.fee_to_date_cents = r.feeToDateCents;
    out.fee_to_date_source = r.feeToDateCents === null ? null : r.feeSource;
    out.fee_per_hour_cents = r.feePerHourCents;
  }
  return out;
}

async function projectsBudget(c: Ctx): Promise<ApiResult> {
  const page = parsePage(c.params);
  if (!page.ok) return err(400, page.error);
  const timezone = await c.deps.timezone(c.ws);
  const today = (c.deps.today ?? todayIn)(timezone);
  const [rows, holidays] = await Promise.all([
    c.deps.rpc<ProjectBudgetSql>("api_project_budgets", { p_ws: c.ws, p_today: today }),
    c.deps.rpc<{ holiday_on: string }>("api_workspace_holidays", { p_ws: c.ws }),
  ]);
  const day = (d: unknown) => (d === null || d === undefined ? null : (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10));
  const clean = rows.map((r) => ({
    ...r,
    starts_on: day(r.starts_on),
    ends_on: day(r.ends_on),
    first_entry_on: day(r.first_entry_on),
    last_entry_on: day(r.last_entry_on),
    months: (r.months ?? []).map((m) => ({ ...m, month: day(m.month)!, cost_cent_minutes: null })),
  }));
  const report = buildProjectsReport(clean, today, new Set(holidays.map((h) => day(h.holiday_on)!)), [], false);
  const data = report.rows.map((r) => projectBudgetJson(r, c.grants));
  return { status: 200, body: { ...pageOf(data, page.value.page, page.value.perPage), today } };
}

async function clients(c: Ctx): Promise<ApiResult> {
  const page = parsePage(c.params);
  if (!page.ok) return err(400, page.error);
  const rows = await c.deps.rpc<ClientRow>("api_clients", { p_ws: c.ws });
  const names = new Map(rows.map((r) => [r.id, r.name]));
  const data = rows.map((r) => ({
    id: r.id,
    name: r.name,
    parent_id: r.parent_id ?? null,
    parent: r.parent_id ? (names.get(r.parent_id) ?? null) : null,
    active: !r.archived,
  }));
  return { status: 200, body: pageOf(data, page.value.page, page.value.perPage) };
}

async function projects(c: Ctx): Promise<ApiResult> {
  const page = parsePage(c.params);
  if (!page.ok) return err(400, page.error);
  const rows = await c.deps.rpc<ProjectRow>("api_projects", { p_ws: c.ws });
  const data = rows.map((r) => {
    const out: Record<string, unknown> = {
      id: r.id,
      name: r.name,
      client_id: r.client_id,
      client: r.client_name,
      type: r.type,
      starts_on: r.starts_on ? String(r.starts_on).slice(0, 10) : null,
      ends_on: r.ends_on ? String(r.ends_on).slice(0, 10) : null,
      budget_hours: r.budget_minutes === null ? null : Math.round((Number(r.budget_minutes) / 60) * 100) / 100,
      archived: r.archived,
    };
    if (c.grants.rates) out.budget_amount_cents = r.budget_cents === null ? null : Number(r.budget_cents);
    return out;
  });
  return { status: 200, body: pageOf(data, page.value.page, page.value.perPage) };
}

async function people(c: Ctx): Promise<ApiResult> {
  const page = parsePage(c.params);
  if (!page.ok) return err(400, page.error);
  const rows = await c.deps.rpc<PersonRow>("api_people", { p_ws: c.ws });
  const data = rows.map((r) => {
    const out: Record<string, unknown> = {
      id: r.id,
      name: personLabel(r.name, r.email, c.grants),
      role: r.role,
      weekly_hours: Math.round((Number(r.weekly_capacity_minutes) / 60) * 100) / 100,
      tracks_time: r.tracks_time,
      archived: r.archived,
    };
    if (c.grants.people) out.email = r.email;
    return out;
  });
  return { status: 200, body: pageOf(data, page.value.page, page.value.perPage) };
}

const HANDLERS: Record<ReadResource, (c: Ctx) => Promise<ApiResult>> = {
  "time-entries": timeEntries,
  hours,
  retainers,
  "projects-budget": projectsBudget,
  clients,
  projects,
  people,
};

export async function readApi(slug: string, resource: string, authorization: string | null, params: URLSearchParams, deps: ReadDeps): Promise<ApiResult> {
  if (!(READ_RESOURCES as readonly string[]).includes(resource)) {
    return err(404, `Unknown resource "${resource.slice(0, 40)}". Use one of: ${READ_RESOURCES.join(", ")}.`);
  }
  const token = bearer(authorization);
  if (!token) return err(401, "Send a workspace API token: Authorization: Bearer tt_...");
  const h = hash(token);
  if (!(deps.limiter ?? defaultLimiter).take(h.slice(0, 16))) {
    return err(429, `Too many requests. A token may send ${READ_REQUESTS_PER_MINUTE} read requests a minute.`, { "Retry-After": "60" });
  }
  const row = await deps.authenticate(h);
  // The same answer for an unknown, revoked or other workspace's token.
  if (!row || row.slug !== slug) return err(401, "This token is not valid for this workspace. It may be revoked, or its creator is no longer an owner or admin.");
  if (!row.scopes.includes(READ_SCOPE)) return err(403, `This token does not have the ${READ_SCOPE} scope.`);
  const r = resource as ReadResource;
  const unknown = unknownParam(r, params);
  if (unknown) return err(400, unknown);
  return HANDLERS[r]({ deps, ws: row.workspace_id, grants: grantsOf(row.scopes), params });
}
