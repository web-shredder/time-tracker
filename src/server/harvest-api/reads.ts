import "server-only";
import { apiError } from "@/domain/harvest-api/errors";
import { envelope, pageOf, parsePaging, type Paging } from "@/domain/harvest-api/pagination";
import { parseBool, parseDate, parseDateTime, parseId } from "@/domain/harvest-api/params";
import {
  billableRateJson,
  clientJson,
  companyJson,
  entryJson,
  projectAssignmentJson,
  projectJson,
  roleJson,
  taskAssignmentJson,
  taskJson,
  timeReportJson,
  userAssignmentJson,
  userJson,
  type BillableRateRow,
  type ClientRow,
  type CompanyRow,
  type EntryRow,
  type ProjectRow,
  type ReportRow,
  type RoleRow,
  type TaskAssignmentRow,
  type TaskRow,
  type UserAssignmentRow,
  type UserRow,
} from "@/domain/harvest-api/serialize";
import { hoursOf } from "@/domain/harvest-api/params";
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

function listFilter(ctx: Ctx): { ok: true; value: ListFilter } | { ok: false; out: Out } {
  const paging = parsePaging(ctx.query);
  if (!paging.ok) return { ok: false, out: apiError(422, paging.error) };
  let isActive: boolean | null = null;
  const a = ctx.query.get("is_active");
  if (a !== null && a !== "") {
    const p = parseBool(a, "is_active");
    if (!p.ok) return { ok: false, out: apiError(422, p.error) };
    isActive = p.value;
  }
  let updatedSince: string | null = null;
  const u = ctx.query.get("updated_since");
  if (u !== null && u !== "") {
    const p = parseDateTime(u, "updated_since");
    if (!p.ok) return { ok: false, out: apiError(422, p.error) };
    updatedSince = p.value;
  }
  return { ok: true, value: { isActive, updatedSince, paging: paging.value } };
}

function applyFilter<T extends Dated & { is_active?: boolean }>(list: T[], f: ListFilter): T[] {
  const since = f.updatedSince ? Date.parse(f.updatedSince) : null;
  return newestFirst(list).filter((r) => (f.isActive === null || r.is_active === f.isActive) && (since === null || time(r.updated_at) >= since));
}

async function intParam(ctx: Ctx, name: string, kind: Parameters<typeof resolveId>[1]): Promise<{ ok: true; ref: string | null } | { ok: false; out: Out }> {
  const raw = ctx.query.get(name);
  if (raw === null || raw === "") return { ok: true, ref: null };
  const id = parseId(raw, name);
  if (!id.ok) return { ok: false, out: apiError(422, id.error) };
  const hit = await resolveId(ctx, kind, id.value);
  // A filter on a record the person cannot read matches nothing, as a filter on an unknown id does.
  return { ok: true, ref: hit ? hit.ref : "00000000-0000-0000-0000-000000000000" };
}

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
  const paging = parsePaging(ctx.query);
  if (!paging.ok) return apiError(422, paging.error);
  if (!ctx.grants.rates) return refused("Billable rates need a token with the rates:read scope.");
  const list = (await rows<BillableRateRow>(ctx, "hv_billable_rates", { p_member: u.id })).map(billableRateJson);
  return ok(pageOf("billable_rates", list, paging.value, ctx.url));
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
  const [ua, ta] = await Promise.all([rows<UserAssignmentRow>(ctx, "hv_user_assignments"), rows<TaskAssignmentRow>(ctx, "hv_task_assignments")]);
  const since = updatedSince ? Date.parse(updatedSince) : null;
  const mine = newestFirst(ua.filter((a) => a.member_id === memberId && a.is_active && (since === null || time(a.updated_at) >= since)));
  return mine.map((a) => projectAssignmentJson(a, ta.filter((t) => t.project_id === a.project_id), ctx.grants));
}

export async function listProjectAssignments(ctx: Ctx): Promise<Out> {
  const u = await userParam(ctx);
  if (!u.ok) return u.out;
  const f = listFilter(ctx);
  if (!f.ok) return f.out;
  return ok(pageOf("project_assignments", await assignmentsFor(ctx, u.id, f.value.updatedSince), f.value.paging, ctx.url));
}

export async function listMyProjectAssignments(ctx: Ctx): Promise<Out> {
  const paging = parsePaging(ctx.query);
  if (!paging.ok) return apiError(422, paging.error);
  return ok(pageOf("project_assignments", await assignmentsFor(ctx, ctx.memberId, null), paging.value, ctx.url));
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
    taskAssignmentJson(a, ctx.grants),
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
  return a ? ok(taskAssignmentJson(a, ctx.grants)) : notFound();
}

export async function listRoles(ctx: Ctx): Promise<Out> {
  if (!isManagerUp(ctx.role)) return refused();
  const paging = parsePaging(ctx.query);
  if (!paging.ok) return apiError(422, paging.error);
  const list = newestFirst((await rows<RoleRow>(ctx, "hv_roles")).filter((r) => r.is_active)).map(roleJson);
  return ok(pageOf("roles", list, paging.value, ctx.url));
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
  return row ?? null;
}

export async function entryParam(ctx: Ctx): Promise<EntryRow | null> {
  const hit = await resolveId(ctx, "time_entry", ctx.params.time_entry_id);
  return hit ? entryByRef(ctx, hit.ref) : null;
}

export const entryOut = (ctx: Ctx, row: EntryRow, status = 200): Out => ok(entryJson(row, ctx.grants, ctx.timezone), status);

const APPROVAL = new Set(["unsubmitted", "submitted", "approved"]);

export async function listTimeEntries(ctx: Ctx): Promise<Out> {
  const paging = parsePaging(ctx.query);
  if (!paging.ok) return apiError(422, paging.error);
  const q = ctx.query;
  const args: Record<string, unknown> = { p_limit: paging.value.perPage, p_offset: (paging.value.page - 1) * paging.value.perPage };
  for (const [name, arg] of [["from", "p_from"], ["to", "p_to"]] as const) {
    const v = q.get(name);
    if (v) {
      const d = parseDate(v, name);
      if (!d.ok) return apiError(422, d.error);
      args[arg] = d.value;
    }
  }
  for (const [name, arg, kind] of [["user_id", "p_member", "user"], ["client_id", "p_client", "client"], ["project_id", "p_project", "project"], ["task_id", "p_task", "task"]] as const) {
    const r = await intParam(ctx, name, kind);
    if (!r.ok) return r.out;
    if (r.ref) args[arg] = r.ref;
  }
  for (const [name, arg] of [["is_billed", "p_billed"], ["is_running", "p_running"]] as const) {
    const v = q.get(name);
    if (v !== null && v !== "") {
      const b = parseBool(v, name);
      if (!b.ok) return apiError(422, b.error);
      args[arg] = b.value;
    }
  }
  const ext = q.get("external_reference_id");
  if (ext !== null && ext !== "") {
    if (ext.length > 64) return apiError(422, "external_reference_id is too long");
    args.p_external = ext;
  }
  const approval = q.get("approval_status");
  if (approval !== null && approval !== "") {
    if (!APPROVAL.has(approval)) return apiError(422, "approval_status must be unsubmitted, submitted or approved");
    args.p_approval = approval;
  }
  const since = q.get("updated_since");
  if (since) {
    const d = parseDateTime(since, "updated_since");
    if (!d.ok) return apiError(422, d.error);
    args.p_updated_since = d.value;
  }
  const list = await rows<EntryRow>(ctx, "hv_time_entries", args);
  // total_count covers every matching row; a page past the end has none to read it from.
  let total = list.length ? Number(list[0].total_count) : 0;
  if (!list.length && paging.value.page > 1) {
    const [first] = await rows<EntryRow>(ctx, "hv_time_entries", { ...args, p_limit: 1, p_offset: 0 });
    total = first ? Number(first.total_count) : 0;
  }
  const now = new Date();
  return ok({ time_entries: list.map((r) => entryJson(r, ctx.grants, ctx.timezone, now)), ...envelope(total, paging.value, ctx.url) });
}

export async function getTimeEntry(ctx: Ctx): Promise<Out> {
  const row = await entryParam(ctx);
  return row ? entryOut(ctx, row) : notFound();
}

// --- Reports ----------------------------------------------------------------------------------

const REPORT_MAX_DAYS = 365;

function reportRange(ctx: Ctx): { ok: true; from: string; to: string; paging: Paging } | { ok: false; out: Out } {
  const paging = parsePaging(ctx.query);
  if (!paging.ok) return { ok: false, out: apiError(422, paging.error) };
  const from = parseDate(ctx.query.get("from"), "from");
  if (!from.ok) return { ok: false, out: apiError(422, ctx.query.get("from") ? from.error : "from is required") };
  const to = parseDate(ctx.query.get("to"), "to");
  if (!to.ok) return { ok: false, out: apiError(422, ctx.query.get("to") ? to.error : "to is required") };
  if (to.value < from.value) return { ok: false, out: apiError(422, "to must be on or after from") };
  const days = (Date.parse(`${to.value}T00:00:00Z`) - Date.parse(`${from.value}T00:00:00Z`)) / 86_400_000;
  if (days > REPORT_MAX_DAYS) return { ok: false, out: apiError(422, "The range may be at most 365 days") };
  return { ok: true, from: from.value, to: to.value, paging: paging.value };
}

async function timeReport(ctx: Ctx, group: "clients" | "projects" | "tasks" | "team"): Promise<Out> {
  const range = reportRange(ctx);
  if (!range.ok) return range.out;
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
  const data = await rows<ReportRow>(ctx, "hv_time_report", { p_from: range.from, p_to: range.to, p_group: "projects" });
  const list = data
    .filter((r) => r.key_int !== null)
    .sort((a, b) => String(a.client_name ?? "").localeCompare(String(b.client_name ?? "")) || String(a.key_name ?? "").localeCompare(String(b.key_name ?? "")))
    .map((r) => {
      const t = timeReportJson("projects", r, ctx.grants);
      return {
        client_id: t.client_id,
        client_name: t.client_name,
        project_id: t.project_id,
        project_name: t.project_name,
        currency: "USD",
        total_hours: t.total_hours,
        uninvoiced_hours: t.billable_hours,
        uninvoiced_expenses: 0,
        uninvoiced_amount: t.billable_amount,
      };
    });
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
    .map((p) => {
      const budget = Number(p.budget_minutes);
      const spent = usedBy.get(p.id) ?? 0;
      return {
        client_id: Number(p.client_int),
        client_name: p.client_name,
        project_id: Number(p.int_id),
        project_name: p.name,
        budget_is_monthly: p.type === "retainer",
        budget_by: "project",
        is_active: p.is_active,
        budget: hoursOf(budget),
        budget_spent: hoursOf(spent),
        budget_remaining: hoursOf(budget - spent),
      };
    });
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
  const paging = parsePaging(ctx.query);
  if (!paging.ok) return apiError(422, paging.error);
  const key = ctx.route.response.kind === "list" ? ctx.route.response.key : "results";
  // A list nested under a user names one the person must be able to read.
  if (ctx.params.user_id) {
    const u = await userParam(ctx);
    if (!u.ok) return u.out;
  }
  return ok(pageOf(key, [], paging.value, ctx.url));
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
  const note = ctx.route.notes?.[0] ?? "This endpoint is not supported.";
  return apiError(422, note);
}

export async function forbiddenCost(): Promise<Out> {
  return apiError(403, "Cost rates are never available through this API.");
}
