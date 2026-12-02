import "server-only";
import { apiError, badDate, badDateTime, BAD_TIMEFRAME, missingParam } from "@/domain/harvest-api/errors";
import { envelope, pageOf, parsePaging, type Paging } from "@/domain/harvest-api/pagination";
import { parseDateTime, parseId, queryBool, queryDate } from "@/domain/harvest-api/params";
import {
  billableRateJson,
  clientJson,
  companyJson,
  contactJson,
  entryJson,
  projectAssignmentJson,
  projectBudgetJson,
  projectJson,
  roleJson,
  taskAssignmentJson,
  taskJson,
  timeReportJson,
  uninvoicedJson,
  userAssignmentJson,
  userJson,
  type BillableRateRow,
  type ClientRow,
  type CompanyRow,
  type ContactRow,
  type EntryRow,
  type ProjectRow,
  type ReportRow,
  type RoleRow,
  type TaskAssignmentRow,
  type TaskRow,
  type UserAssignmentRow,
  type UserRow,
} from "@/domain/harvest-api/serialize";
import { isAdminUp, isManagerUp, notFound, ok, refused, resolveId, rows, type Ctx, type Out } from "./context";

// GET handlers. Each reads through a public.hv_* function with the person's own client, so the
// database returns what that person may read; the role checks here only add Harvest's narrower
// rules (a member cannot list people, clients, projects, tasks or roles).

type Dated = { created_at: unknown; updated_at: unknown };

const time = (v: unknown) => new Date(v instanceof Date ? v.toISOString() : String(v)).getTime();

/** Harvest lists newest first. */
function newestFirst<T extends Dated & { int_id?: unknown }>(list: T[]): T[] {
  return [...list].sort((a, b) => time(b.created_at) - time(a.created_at) || Number(b.int_id ?? 0) - Number(a.int_id ?? 0));
}

type ListFilter = { isActive: boolean | null; updatedSince: string | null; paging: Paging };

/** page, per_page and cursor; a bad value is Harvest's 400 (422 for a cursor). */
function paging(ctx: Ctx): { ok: true; value: Paging } | { ok: false; out: Out } {
  const p = parsePaging(ctx.query);
  return p.ok ? p : { ok: false, out: apiError(p.status, p.error) };
}

/** updated_since, or a 400 with Harvest's message. */
function updatedSince(ctx: Ctx): { ok: true; value: string | null } | { ok: false; out: Out } {
  const u = ctx.query.get("updated_since");
  if (u === null || u === "") return { ok: true, value: null };
  const p = parseDateTime(u, "updated_since");
  return p.ok ? { ok: true, value: p.value } : { ok: false, out: apiError(400, badDateTime("updated_since", u)) };
}

function listFilter(ctx: Ctx): { ok: true; value: ListFilter } | { ok: false; out: Out } {
  const pg = paging(ctx);
  if (!pg.ok) return pg;
  const since = updatedSince(ctx);
  if (!since.ok) return since;
  return { ok: true, value: { isActive: queryBool(ctx.query.get("is_active")), updatedSince: since.value, paging: pg.value } };
}

function applyFilter<T extends Dated & { is_active?: boolean }>(list: T[], f: ListFilter): T[] {
  const since = f.updatedSince ? Date.parse(f.updatedSince) : null;
  return newestFirst(list).filter((r) => (f.isActive === null || r.is_active === f.isActive) && (since === null || time(r.updated_at) >= since));
}

async function intParam(ctx: Ctx, name: string, kind: Parameters<typeof resolveId>[1]): Promise<{ ok: true; ref: string | null } | { ok: false; out: Out }> {
  const raw = ctx.query.get(name);
  if (raw === null || raw === "") return { ok: true, ref: null };
  const id = parseId(raw, name);
  // A filter that is not an id, or names a record the person cannot read, matches nothing, as
  // Harvest answers a filter on an unknown id.
  const hit = id.ok ? await resolveId(ctx, kind, id.value) : null;
  return { ok: true, ref: hit ? hit.ref : NO_MATCH };
}

const NO_MATCH = "00000000-0000-0000-0000-000000000000";

// --- Company and users ----------------------------------------------------------------------

export async function getCompany(ctx: Ctx): Promise<Out> {
  const [row] = await rows<CompanyRow>(ctx, "hv_company");
  if (!row) return notFound();
  return ok(companyJson(row, ctx.origin));
}

async function users(ctx: Ctx): Promise<UserRow[]> {
  return rows<UserRow>(ctx, "hv_users");
}

export async function listUsers(ctx: Ctx): Promise<Out> {
  if (!isManagerUp(ctx.role)) return refused();
  const f = listFilter(ctx);
  if (!f.ok) return f.out;
  const list = applyFilter(await users(ctx), f.value).map((u) => userJson(u, ctx.grants, ctx.timezone));
  return ok(pageOf("users", list, f.value.paging, ctx.url));
}

export async function getMe(ctx: Ctx): Promise<Out> {
  const me = (await users(ctx)).find((u) => u.id === ctx.memberId);
  return me ? ok(userJson(me, ctx.grants, ctx.timezone)) : notFound();
}

/** The person behind {user_id}; a member may name only themselves. */
async function userParam(ctx: Ctx): Promise<{ ok: true; id: string } | { ok: false; out: Out }> {
  const hit = await resolveId(ctx, "user", ctx.params.user_id);
  if (!hit) return { ok: false, out: notFound() };
  if (hit.ref !== ctx.memberId && !isManagerUp(ctx.role)) return { ok: false, out: refused() };
  return { ok: true, id: hit.ref };
}

export async function getUser(ctx: Ctx): Promise<Out> {
  const u = await userParam(ctx);
  if (!u.ok) return u.out;
  const row = (await users(ctx)).find((x) => x.id === u.id);
  return row ? ok(userJson(row, ctx.grants, ctx.timezone)) : notFound();
}

export async function listBillableRates(ctx: Ctx): Promise<Out> {
  const u = await userParam(ctx);
  if (!u.ok) return u.out;
  const pg = paging(ctx);
  if (!pg.ok) return pg.out;
  if (!ctx.grants.rates) return refused("Billable rates need a token with the rates:read scope.");
  // Oldest first, as Harvest lists them (hv_billable_rates orders by start date).
  const list = (await rows<BillableRateRow>(ctx, "hv_billable_rates", { p_member: u.id })).map(billableRateJson);
  return ok(pageOf("billable_rates", list, pg.value, ctx.url));
}

export async function getBillableRate(ctx: Ctx): Promise<Out> {
  const u = await userParam(ctx);
  if (!u.ok) return u.out;
  if (!ctx.grants.rates) return refused("Billable rates need a token with the rates:read scope.");
  const hit = await resolveId(ctx, "billable_rate", ctx.params.billable_rate_id);
  if (!hit) return notFound();
  const row = (await rows<BillableRateRow & { id: string }>(ctx, "hv_billable_rates", { p_member: u.id })).find((r) => r.id === hit.ref);
  return row ? ok(billableRateJson(row)) : notFound();
}

async function assignmentsFor(ctx: Ctx, memberId: string, updatedSince: string | null): Promise<Record<string, unknown>[]> {
  const [ua, ta, projects] = await Promise.all([
    rows<UserAssignmentRow>(ctx, "hv_user_assignments"),
    rows<TaskAssignmentRow>(ctx, "hv_task_assignments"),
    rows<ProjectRow>(ctx, "hv_projects"),
  ]);
  const billable = new Map(projects.map((p) => [p.id, p.type === "retainer" || p.type === "fixed_fee" || p.type === "hourly"]));
  const since = updatedSince ? Date.parse(updatedSince) : null;
  const mine = newestFirst(ua.filter((a) => a.member_id === memberId && a.is_active && (since === null || time(a.updated_at) >= since)));
  return mine.map((a) => projectAssignmentJson(a, ta.filter((t) => t.project_id === a.project_id), ctx.grants, billable.get(a.project_id) ?? true));
}

export async function listProjectAssignments(ctx: Ctx): Promise<Out> {
  const u = await userParam(ctx);
  if (!u.ok) return u.out;
  const f = listFilter(ctx);
  if (!f.ok) return f.out;
  return ok(pageOf("project_assignments", await assignmentsFor(ctx, u.id, f.value.updatedSince), f.value.paging, ctx.url));
}

export async function listMyProjectAssignments(ctx: Ctx): Promise<Out> {
  const f = listFilter(ctx);
  if (!f.ok) return f.out;
  return ok(pageOf("project_assignments", await assignmentsFor(ctx, ctx.memberId, f.value.updatedSince), f.value.paging, ctx.url));
}

// --- Clients, projects, tasks, assignments, roles ---------------------------------------------

export async function listClients(ctx: Ctx): Promise<Out> {
  if (!isManagerUp(ctx.role)) return refused();
  const f = listFilter(ctx);
  if (!f.ok) return f.out;
  const list = applyFilter(await rows<ClientRow>(ctx, "hv_clients"), f.value).map(clientJson);
  return ok(pageOf("clients", list, f.value.paging, ctx.url));
}

export async function getClient(ctx: Ctx): Promise<Out> {
  if (!isManagerUp(ctx.role)) return refused();
  const hit = await resolveId(ctx, "client", ctx.params.client_id);
  if (!hit) return notFound();
  const row = (await rows<ClientRow>(ctx, "hv_clients")).find((c) => c.id === hit.ref);
  return row ? ok(clientJson(row)) : notFound();
}

// --- Client contacts ---------------------------------------------------------------------------

/** The workspace's contacts, newest first, as the person may read them (owners, admins and managers). */
async function contactRows(ctx: Ctx): Promise<ContactRow[]> {
  return newestFirst(await rows<ContactRow>(ctx, "hv_contacts"));
}

export async function listContacts(ctx: Ctx): Promise<Out> {
  if (!isManagerUp(ctx.role)) return refused();
  const f = listFilter(ctx);
  if (!f.ok) return f.out;
  const client = await intParam(ctx, "client_id", "client");
  if (!client.ok) return client.out;
  const list = applyFilter(
    (await contactRows(ctx)).filter((c) => client.ref === null || c.client_id === client.ref),
    { ...f.value, isActive: null },
  ).map(contactJson);
  return ok(pageOf("contacts", list, f.value.paging, ctx.url));
}

export async function getContact(ctx: Ctx): Promise<Out> {
  if (!isManagerUp(ctx.role)) return refused();
  const hit = await resolveId(ctx, "contact", ctx.params.contact_id);
  if (!hit) return notFound();
  const row = (await contactRows(ctx)).find((c) => c.id === hit.ref);
  return row ? ok(contactJson(row)) : notFound();
}

/** Projects the person may see in this API: every project for an owner or admin, the projects a manager is on. */
export async function visibleProjects(ctx: Ctx): Promise<ProjectRow[]> {
  const all = await rows<ProjectRow>(ctx, "hv_projects");
  if (isAdminUp(ctx.role)) return all;
  if (ctx.role === "manager") return all.filter((p) => p.caller_assigned || p.caller_manages);
  return [];
}

export async function listProjects(ctx: Ctx): Promise<Out> {
  if (!isManagerUp(ctx.role)) return refused();
  const f = listFilter(ctx);
  if (!f.ok) return f.out;
  const client = await intParam(ctx, "client_id", "client");
  if (!client.ok) return client.out;
  const list = applyFilter(
    (await visibleProjects(ctx)).filter((p) => client.ref === null || p.client_id === client.ref),
    f.value,
  ).map((p) => projectJson(p, ctx.grants));
  return ok(pageOf("projects", list, f.value.paging, ctx.url));
}

export async function projectParam(ctx: Ctx): Promise<ProjectRow | null> {
  const hit = await resolveId(ctx, "project", ctx.params.project_id);
  if (!hit) return null;
  return (await visibleProjects(ctx)).find((p) => p.id === hit.ref) ?? null;
}

export async function getProject(ctx: Ctx): Promise<Out> {
  if (!isManagerUp(ctx.role)) return refused();
  const p = await projectParam(ctx);
  return p ? ok(projectJson(p, ctx.grants)) : notFound();
}

export async function listTasks(ctx: Ctx): Promise<Out> {
  if (!isManagerUp(ctx.role)) return refused();
  const f = listFilter(ctx);
  if (!f.ok) return f.out;
  const list = applyFilter(await rows<TaskRow>(ctx, "hv_tasks"), f.value).map(taskJson);
  return ok(pageOf("tasks", list, f.value.paging, ctx.url));
}

export async function getTask(ctx: Ctx): Promise<Out> {
  if (!isManagerUp(ctx.role)) return refused();
  const hit = await resolveId(ctx, "task", ctx.params.task_id);
  if (!hit) return notFound();
  const row = (await rows<TaskRow>(ctx, "hv_tasks")).find((t) => t.id === hit.ref);
  return row ? ok(taskJson(row)) : notFound();
}

async function userAssignmentRows(ctx: Ctx): Promise<UserAssignmentRow[]> {
  const visible = new Set((await visibleProjects(ctx)).map((p) => p.id));
  return (await rows<UserAssignmentRow>(ctx, "hv_user_assignments")).filter((a) => visible.has(a.project_id));
}

async function taskAssignmentRows(ctx: Ctx): Promise<TaskAssignmentRow[]> {
  const visible = new Set((await visibleProjects(ctx)).map((p) => p.id));
  return (await rows<TaskAssignmentRow>(ctx, "hv_task_assignments")).filter((a) => visible.has(a.project_id));
}

async function listUA(ctx: Ctx, projectId: string | null): Promise<Out> {
  if (!isManagerUp(ctx.role)) return refused();
  const f = listFilter(ctx);
  if (!f.ok) return f.out;
  const user = await intParam(ctx, "user_id", "user");
  if (!user.ok) return user.out;
  const list = applyFilter(
    (await userAssignmentRows(ctx)).filter((a) => (projectId === null || a.project_id === projectId) && (user.ref === null || a.member_id === user.ref)),
    f.value,
  ).map((a) => userAssignmentJson(a, ctx.grants));
  return ok(pageOf("user_assignments", list, f.value.paging, ctx.url));
}

export const listUserAssignments = (ctx: Ctx) => listUA(ctx, null);

export async function listProjectUserAssignments(ctx: Ctx): Promise<Out> {
  if (!isManagerUp(ctx.role)) return refused();
  const p = await projectParam(ctx);
  return p ? listUA(ctx, p.id) : notFound();
}

export async function findUserAssignment(ctx: Ctx): Promise<UserAssignmentRow | null> {
  const p = await projectParam(ctx);
  if (!p) return null;
  const hit = await resolveId(ctx, "user_assignment", ctx.params.user_assignment_id);
  if (!hit || hit.ref !== p.id) return null;
  return (await userAssignmentRows(ctx)).find((a) => a.project_id === hit.ref && a.member_id === hit.ref2) ?? null;
}

export async function getUserAssignment(ctx: Ctx): Promise<Out> {
  if (!isManagerUp(ctx.role)) return refused();
  const a = await findUserAssignment(ctx);
  return a ? ok(userAssignmentJson(a, ctx.grants)) : notFound();
}

async function listTA(ctx: Ctx, projectId: string | null): Promise<Out> {
  if (!isManagerUp(ctx.role)) return refused();
  const f = listFilter(ctx);
  if (!f.ok) return f.out;
  const list = applyFilter((await taskAssignmentRows(ctx)).filter((a) => projectId === null || a.project_id === projectId), f.value).map((a) =>
    taskAssignmentJson(a),
  );
  return ok(pageOf("task_assignments", list, f.value.paging, ctx.url));
}

export const listTaskAssignments = (ctx: Ctx) => listTA(ctx, null);

export async function listProjectTaskAssignments(ctx: Ctx): Promise<Out> {
  if (!isManagerUp(ctx.role)) return refused();
  const p = await projectParam(ctx);
  return p ? listTA(ctx, p.id) : notFound();
}

export async function findTaskAssignment(ctx: Ctx): Promise<TaskAssignmentRow | null> {
  const p = await projectParam(ctx);
  if (!p) return null;
  const hit = await resolveId(ctx, "task_assignment", ctx.params.task_assignment_id);
  if (!hit || hit.ref !== p.id) return null;
  return (await taskAssignmentRows(ctx)).find((a) => a.project_id === hit.ref && a.task_id === hit.ref2) ?? null;
}

export async function getTaskAssignment(ctx: Ctx): Promise<Out> {
  if (!isManagerUp(ctx.role)) return refused();
  const a = await findTaskAssignment(ctx);
  return a ? ok(taskAssignmentJson(a)) : notFound();
}

export async function listRoles(ctx: Ctx): Promise<Out> {
  if (!isManagerUp(ctx.role)) return refused();
  const f = listFilter(ctx);
  if (!f.ok) return f.out;
  const active = (await rows<RoleRow>(ctx, "hv_roles")).filter((r) => r.is_active);
  const list = applyFilter(active, { ...f.value, isActive: null }).map(roleJson);
  return ok(pageOf("roles", list, f.value.paging, ctx.url));
}

export async function getRole(ctx: Ctx): Promise<Out> {
  if (!isManagerUp(ctx.role)) return refused();
  const hit = await resolveId(ctx, "role", ctx.params.role_id);
  if (!hit) return notFound();
  const row = (await rows<RoleRow>(ctx, "hv_roles")).find((r) => r.id === hit.ref && r.is_active);
  return row ? ok(roleJson(row)) : notFound();
}

// --- Time entries -----------------------------------------------------------------------------

/** One entry or running timer by its database ref, as the person may read it. */
export async function entryByRef(ctx: Ctx, ref: string): Promise<EntryRow | null> {
  const [row] = await rows<EntryRow>(ctx, "hv_time_entries", { p_ref: ref, p_limit: 1 });
  return row ? (await withOwnRates(ctx, [row]))[0] : null;
}

/** Marks the entries whose person has their own rate on the project, for user_assignment.use_default_rates. */
async function withOwnRates(ctx: Ctx, list: EntryRow[]): Promise<EntryRow[]> {
  if (!list.length) return list;
  const own = new Set(
    (await rows<UserAssignmentRow>(ctx, "hv_user_assignments")).filter((a) => a.has_own_rate).map((a) => `${a.project_id}:${a.member_id}`),
  );
  return list.map((r) => ({ ...r, ua_own_rate: own.has(`${r.project_id}:${r.member_id}`) }));
}

export async function entryParam(ctx: Ctx): Promise<EntryRow | null> {
  const hit = await resolveId(ctx, "time_entry", ctx.params.time_entry_id);
  return hit ? entryByRef(ctx, hit.ref) : null;
}

export const entryOut = (ctx: Ctx, row: EntryRow, status = 200): Out => ok(entryJson(row, ctx.grants, ctx.timezone), status);

const APPROVAL = new Set(["unsubmitted", "submitted", "approved"]);

export async function listTimeEntries(ctx: Ctx): Promise<Out> {
  const pg = paging(ctx);
  if (!pg.ok) return pg.out;
  const paged = pg.value;
  const q = ctx.query;
  const args: Record<string, unknown> = { p_limit: paged.perPage, p_offset: (paged.page - 1) * paged.perPage };
  for (const [name, arg] of [["from", "p_from"], ["to", "p_to"]] as const) {
    const v = q.get(name);
    if (v) {
      const d = queryDate(v);
      if (!d.ok) return apiError(400, badDate(name, v));
      args[arg] = d.value;
    }
  }
  for (const [name, arg, kind] of [["user_id", "p_member", "user"], ["client_id", "p_client", "client"], ["project_id", "p_project", "project"], ["task_id", "p_task", "task"]] as const) {
    const r = await intParam(ctx, name, kind);
    if (!r.ok) return r.out;
    if (r.ref) args[arg] = r.ref;
  }
  // A boolean filter other than true or false is ignored, as Harvest ignores it.
  for (const [name, arg] of [["is_billed", "p_billed"], ["is_running", "p_running"]] as const) {
    const b = queryBool(q.get(name));
    if (b !== null) args[arg] = b;
  }
  const ext = q.get("external_reference_id");
  if (ext !== null && ext !== "") {
    // No Asana task id is that long, so it matches nothing.
    if (ext.length > 64) return ok({ time_entries: [], ...envelope(0, paged, ctx.url) });
    args.p_external = ext;
  }
  const approval = q.get("approval_status");
  if (approval !== null && approval !== "") {
    // An unknown status matches no entry, as in Harvest.
    if (!APPROVAL.has(approval)) return ok({ time_entries: [], ...envelope(0, paged, ctx.url) });
    args.p_approval = approval;
  }
  const since = updatedSince(ctx);
  if (!since.ok) return since.out;
  if (since.value) args.p_updated_since = since.value;
  const list = await withOwnRates(ctx, await rows<EntryRow>(ctx, "hv_time_entries", args));
  // total_count covers every matching row; a page past the end has none to read it from.
  let total = list.length ? Number(list[0].total_count) : 0;
  if (!list.length && paged.page > 1) {
    const [first] = await rows<EntryRow>(ctx, "hv_time_entries", { ...args, p_limit: 1, p_offset: 0 });
    total = first ? Number(first.total_count) : 0;
  }
  const now = new Date();
  return ok({ time_entries: list.map((r) => entryJson(r, ctx.grants, ctx.timezone, now)), ...envelope(total, paged, ctx.url) });
}

export async function getTimeEntry(ctx: Ctx): Promise<Out> {
  const row = await entryParam(ctx);
  return row ? entryOut(ctx, row) : notFound();
}

// --- Reports ----------------------------------------------------------------------------------

/**
 * A report's from and to, as Harvest checks them: each is required (400), a bad date is a 400, a
 * range longer than a calendar year (to after from plus one year) is a 400, and to before from is
 * an empty report. Returns empty: true for that last case.
 */
function reportRange(ctx: Ctx): { ok: true; from: string; to: string; paging: Paging; empty: boolean } | { ok: false; out: Out } {
  const pg = paging(ctx);
  if (!pg.ok) return pg;
  const dates: string[] = [];
  for (const name of ["from", "to"] as const) {
    const raw = ctx.query.get(name);
    if (raw === null || raw.trim() === "") return { ok: false, out: apiError(400, missingParam(name)) };
    const d = queryDate(raw);
    if (!d.ok) return { ok: false, out: apiError(400, badDate(name, raw)) };
    dates.push(d.value);
  }
  const [from, to] = dates;
  if (to > oneYearAfter(from)) return { ok: false, out: apiError(400, BAD_TIMEFRAME) };
  return { ok: true, from, to, paging: pg.value, empty: to < from };
}

/** The same day one year later (February 29 to February 28). */
function oneYearAfter(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const next = new Date(Date.UTC(y + 1, m - 1, d));
  if (next.getUTCMonth() !== m - 1) next.setUTCDate(0);
  return next.toISOString().slice(0, 10);
}

async function timeReport(ctx: Ctx, group: "clients" | "projects" | "tasks" | "team"): Promise<Out> {
  const range = reportRange(ctx);
  if (!range.ok) return range.out;
  if (range.empty) return ok(pageOf("results", [], range.paging, ctx.url));
  const data = await rows<ReportRow>(ctx, "hv_time_report", { p_from: range.from, p_to: range.to, p_group: group });
  let people: Map<string, { capacity: number; avatar: string }> | undefined;
  if (group === "team") {
    people = new Map((await rows<UserRow>(ctx, "hv_users")).map((u) => [u.id, { capacity: Number(u.weekly_capacity_minutes), avatar: u.avatar_url ?? "" }]));
  }
  const list = data
    .filter((r) => r.key_int !== null)
    .sort((a, b) => String(a.key_name ?? "").localeCompare(String(b.key_name ?? "")))
    .map((r) => timeReportJson(group, r, ctx.grants, people));
  return ok(pageOf("results", list, range.paging, ctx.url));
}

export const reportTimeClients = (ctx: Ctx) => timeReport(ctx, "clients");
export const reportTimeProjects = (ctx: Ctx) => timeReport(ctx, "projects");
export const reportTimeTasks = (ctx: Ctx) => timeReport(ctx, "tasks");
export const reportTimeTeam = (ctx: Ctx) => timeReport(ctx, "team");

export async function reportUninvoiced(ctx: Ctx): Promise<Out> {
  const range = reportRange(ctx);
  if (!range.ok) return range.out;
  if (range.empty) return ok(pageOf("results", [], range.paging, ctx.url));
  const data = await rows<ReportRow>(ctx, "hv_time_report", { p_from: range.from, p_to: range.to, p_group: "projects" });
  const list = data
    .filter((r) => r.key_int !== null)
    .sort((a, b) => String(a.client_name ?? "").localeCompare(String(b.client_name ?? "")) || String(a.key_name ?? "").localeCompare(String(b.key_name ?? "")))
    .map((r) => uninvoicedJson(r, ctx.grants));
  return ok(pageOf("results", list, range.paging, ctx.url));
}

export async function reportProjectBudget(ctx: Ctx): Promise<Out> {
  const f = listFilter(ctx);
  if (!f.ok) return f.out;
  const [projects, used] = await Promise.all([visibleProjectsForReport(ctx), rows<{ project_id: string; minutes_used: number | string }>(ctx, "hv_project_budget_report")]);
  const usedBy = new Map(used.map((u) => [u.project_id, Number(u.minutes_used)]));
  const list = projects
    .filter((p) => p.budget_minutes !== null && p.budget_minutes !== undefined && (f.value.isActive === null || p.is_active === f.value.isActive))
    .sort((a, b) => a.client_name.localeCompare(b.client_name) || a.name.localeCompare(b.name))
    .map((p) => projectBudgetJson({ project: p, minutesSpent: usedBy.get(p.id) ?? 0 }));
  return ok(pageOf("results", list, f.value.paging, ctx.url));
}

/** The budget report: an owner or admin every project, a manager the projects they are on, a member the projects they are assigned to. */
async function visibleProjectsForReport(ctx: Ctx): Promise<ProjectRow[]> {
  const all = await rows<ProjectRow>(ctx, "hv_projects");
  if (isAdminUp(ctx.role)) return all;
  return all.filter((p) => p.caller_assigned || p.caller_manages);
}

// --- Objects this app does not have -------------------------------------------------------------

export async function emptyList(ctx: Ctx): Promise<Out> {
  const pg = paging(ctx);
  if (!pg.ok) return pg.out;
  const key = ctx.route.response.kind === "list" ? ctx.route.response.key : "results";
  // A list nested under a user names one the person must be able to read.
  if (ctx.params.user_id) {
    const u = await userParam(ctx);
    if (!u.ok) return u.out;
  }
  return ok(pageOf(key, [], pg.value, ctx.url));
}

export async function emptyReport(ctx: Ctx): Promise<Out> {
  const range = reportRange(ctx);
  if (!range.ok) return range.out;
  return ok(pageOf("results", [], range.paging, ctx.url));
}

export async function notFoundHandler(): Promise<Out> {
  return notFound();
}

export async function unsupportedWrite(ctx: Ctx): Promise<Out> {
  // 422 with message, the shape of Harvest's validation errors.
  const note = ctx.route.notes?.[0] ?? "This endpoint is not supported.";
  return apiError(422, note);
}

export async function forbiddenCost(): Promise<Out> {
  return apiError(403, "Cost rates are never available through this API.");
}
