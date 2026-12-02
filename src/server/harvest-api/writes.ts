import "server-only";
import { taskGidFromUrl } from "@/domain/asana/tasks";
import { apiError, blank } from "@/domain/harvest-api/errors";
import { parseBool, parseDate, parseHours, parseId, parseIdList, parseMoney, parseString, parseTimeOfDay } from "@/domain/harvest-api/params";
import { splitName, type ContactRow, type RoleRow, type TaskAssignmentRow, type UserRow } from "@/domain/harvest-api/serialize";
import { todayIn } from "@/domain/week";
import { utcToZoned, zonedToUtc } from "@/domain/zoned";
import { createClient, setClientActive, updateClient } from "../clients";
import { deleteEntry, saveEntry } from "../entries";
import { addTeamMembers, archiveTeam, createTeam, removeTeamMember, updateTeam } from "../groups";
import { archiveMember, inviteMember, updateMember } from "../members";
import { archiveProject, createProject, setProjectMembers, setProjectTasks, updateProject } from "../projects";
import { removeMember } from "../deletion/actions";
import { deleteClientContact, saveClientContact } from "../invoicing/actions";
import { addMemberRate } from "../rates";
import { archiveTask, createTask, updateTask } from "../tasks";
import { discardTimer, startTimer, stopTimer, updateTimer } from "../timer";
import { empty, invalid, isAdminUp, notFound, refused, resolveId, rows, type Ctx, type Out } from "./context";
import {
  entryByRef,
  entryOut,
  entryParam,
  findTaskAssignment,
  findUserAssignment,
  getBillableRate as readBillableRate,
  getClient as readClient,
  getContact as readContact,
  getProject as readProject,
  getRole as readRole,
  getTask as readTask,
  getUser as readUser,
  getTaskAssignment as readTaskAssignment,
  getUserAssignment as readUserAssignment,
  projectParam,
} from "./reads";

// Writes. Each one calls the same server function the app's screens call, inside the token's
// person (src/lib/api-caller), so the role checks, row-level security, the month lock, the
// billable rule, the task list and the notes rule apply exactly as in the app. Nothing here
// writes a table directly. A refusal from the app becomes a 403 when it is about permission and a
// 422 otherwise.

type ActionResult = { ok: true; [k: string]: unknown } | { ok: false; error: string };

const PERMISSION = /permission|^Only an? |cannot log time|not a member of this workspace|cannot edit/i;
const MISSING = /not found|no longer exists/i;

/**
 * Runs an app action. Some actions end with next/cache refresh(), which only works inside a Server
 * Action and throws in a route handler after the write has finished; that throw is read as success.
 */
async function act<T extends ActionResult>(fn: () => Promise<T>): Promise<T | { ok: true; refreshed: true }> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof Error && /refresh can only be called from within a Server Action/.test(error.message)) return { ok: true, refreshed: true };
    throw error;
  }
}

function refusal(error: string): Out {
  if (PERMISSION.test(error)) return refused(error);
  if (MISSING.test(error)) return apiError(404, error);
  return invalid(error);
}

const has = (body: Record<string, unknown>, key: string) => Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined;

/** Harvest's 422 for required fields that are absent, null or empty: "Project can't be blank, Task can't be blank". */
function requireFields(body: Record<string, unknown>, keys: string[]): Out | null {
  const missing = keys.filter((k) => !has(body, k) || body[k] === null || (typeof body[k] === "string" && (body[k] as string).trim() === ""));
  return missing.length ? invalid(blank(missing)) : null;
}

async function idFor(ctx: Ctx, kind: Parameters<typeof resolveId>[1], value: unknown, name: string): Promise<{ ok: true; ref: string } | { ok: false; out: Out }> {
  const id = parseId(value, name);
  if (!id.ok) return { ok: false, out: invalid(id.error) };
  const hit = await resolveId(ctx, kind, id.value);
  if (!hit) return { ok: false, out: invalid(`${name} was not found`) };
  return { ok: true, ref: hit.ref };
}

/** The Asana task id from an external_reference object: its id, or the task in its permalink. */
function asanaGid(value: unknown): { ok: true; gid: string | null } | { ok: false; out: Out } {
  if (value === null) return { ok: true, gid: null };
  if (typeof value !== "object" || Array.isArray(value)) return { ok: false, out: invalid("external_reference must be an object") };
  const ref = value as Record<string, unknown>;
  const id = typeof ref.id === "string" || typeof ref.id === "number" ? String(ref.id).trim() : "";
  if (/^\d{1,30}$/.test(id)) return { ok: true, gid: id };
  if (typeof ref.permalink === "string" && ref.permalink.length <= 500) {
    const gid = taskGidFromUrl(ref.permalink);
    if (gid) return { ok: true, gid };
  }
  return { ok: false, out: invalid("external_reference must name an Asana task by id or permalink") };
}

function notes(value: unknown): { ok: true; note: string } | { ok: false; out: Out } {
  if (value === null || value === undefined) return { ok: true, note: "" };
  if (typeof value !== "string") return { ok: false, out: invalid("notes must be a string") };
  if (value.length > 2000) return { ok: false, out: invalid("notes is too long (maximum is 2000 characters)") };
  return { ok: true, note: value };
}

// --- Time entries -----------------------------------------------------------------------------

export async function createTimeEntry(ctx: Ctx): Promise<Out> {
  const b = ctx.body;
  const missing = requireFields(b, ["project_id", "task_id", "spent_date"]);
  if (missing) return missing;
  const project = await idFor(ctx, "project", b.project_id, "project_id");
  if (!project.ok) return project.out;
  const task = await idFor(ctx, "task", b.task_id, "task_id");
  if (!task.ok) return task.out;
  const date = parseDate(b.spent_date, "spent_date");
  if (!date.ok) return invalid(date.error);
  let memberId = ctx.memberId;
  if (has(b, "user_id") && b.user_id !== null) {
    const user = await idFor(ctx, "user", b.user_id, "user_id");
    if (!user.ok) return user.out;
    memberId = user.ref;
  }
  const n = notes(b.notes);
  if (!n.ok) return n.out;
  let gid: string | null | undefined;
  if (has(b, "external_reference")) {
    const g = asanaGid(b.external_reference);
    if (!g.ok) return g.out;
    gid = g.gid;
  }

  let start: number | null = null;
  if (has(b, "started_time") && b.started_time !== null) {
    const s = parseTimeOfDay(b.started_time, "started_time");
    if (!s.ok) return invalid(s.error);
    start = s.value;
  }
  let minutes: number | null = null;
  if (has(b, "hours") && b.hours !== null) {
    const h = parseHours(b.hours, "hours");
    if (!h.ok) return invalid(h.error);
    minutes = h.value;
  }
  if (has(b, "ended_time") && b.ended_time !== null) {
    const e = parseTimeOfDay(b.ended_time, "ended_time");
    if (!e.ok) return invalid(e.error);
    const from = start ?? null;
    if (from === null) return invalid("started_time is required with ended_time");
    if (e.value <= from) return invalid("ended_time must be after started_time");
    minutes = e.value - from;
  }

  if (minutes === null) {
    // No duration and no end: a timer starts, as in Harvest. Timers belong to one person.
    if (memberId !== ctx.memberId) return invalid("A timer can only be started for the token's own person. Send hours to log time for someone else.");
    if (date.value !== todayIn(ctx.timezone)) return invalid("A timer starts today. Send hours or started_time and ended_time for another date.");
    const started = await act(() => startTimer(ctx.slug, { projectId: project.ref, taskId: task.ref, note: n.note, asanaTaskGid: gid ?? undefined }));
    if (!started.ok) return refusal(started.error);
    const [row] = await rows<{ ref: string }>(ctx, "hv_time_entries", { p_member: ctx.memberId, p_running: true, p_limit: 1 });
    const full = row ? await entryByRef(ctx, row.ref) : null;
    await ctx.audit("time_entries", null, { timer: "started" });
    return full ? entryOut(ctx, full, 201) : apiError(500, "The timer started but could not be read. List running entries to find it.");
  }

  const startsAt = start === null ? undefined : zonedToUtc(date.value, start, ctx.timezone);
  const endsAt = start === null ? undefined : zonedToUtc(date.value, start + minutes, ctx.timezone);
  const saved = await act(() =>
    saveEntry(ctx.slug, { memberId, projectId: project.ref, taskId: task.ref, entryDate: date.value, minutes: minutes!, note: n.note, startsAt, endsAt, asanaTaskGid: gid }),
  );
  if (!saved.ok) return refusal(saved.error);
  const id = (saved as { entry?: { id: string } }).entry?.id;
  const row = id ? await entryByRef(ctx, id) : null;
  await ctx.audit("time_entries", id ?? null);
  return row ? entryOut(ctx, row, 201) : apiError(500, "The entry was saved but could not be read.");
}

export async function updateTimeEntry(ctx: Ctx): Promise<Out> {
  const row = await entryParam(ctx);
  if (!row) return notFound();
  const b = ctx.body;
  let projectId = row.project_id;
  let taskId = row.task_id;
  if (has(b, "project_id")) {
    const p = await idFor(ctx, "project", b.project_id, "project_id");
    if (!p.ok) return p.out;
    projectId = p.ref;
  }
  if (has(b, "task_id")) {
    const t = await idFor(ctx, "task", b.task_id, "task_id");
    if (!t.ok) return t.out;
    taskId = t.ref;
  }
  let note = row.note;
  if (has(b, "notes")) {
    const n = notes(b.notes);
    if (!n.ok) return n.out;
    note = n.note;
  }
  let gid: string | null | undefined;
  if (has(b, "external_reference")) {
    const g = asanaGid(b.external_reference);
    if (!g.ok) return g.out;
    gid = g.gid;
  }

  if (row.is_running) {
    if (row.member_id !== ctx.memberId) return refused("Only the person running a timer can change it.");
    if (has(b, "hours") || has(b, "spent_date") || has(b, "started_time") || has(b, "ended_time")) return invalid("Stop the timer before changing its time.");
    const changed = await act(() => updateTimer(ctx.slug, { projectId, taskId, note, asanaTaskGid: gid }));
    if (!changed.ok) return refusal(changed.error);
    await ctx.audit("timers", null, { timer: "changed" });
    const fresh = await entryByRef(ctx, row.ref);
    return fresh ? entryOut(ctx, fresh) : notFound();
  }

  let date = typeof row.spent_date === "string" ? row.spent_date.slice(0, 10) : new Date(String(row.spent_date)).toISOString().slice(0, 10);
  if (has(b, "spent_date")) {
    const d = parseDate(b.spent_date, "spent_date");
    if (!d.ok) return invalid(d.error);
    date = d.value;
  }
  const iso = (v: unknown) => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : String(v));
  const oldStart = iso(row.starts_at) ? utcToZoned(iso(row.starts_at)!, ctx.timezone).minutes : null;
  let start: number | null = oldStart;
  let minutes = Number(row.minutes);
  if (has(b, "started_time")) {
    if (b.started_time === null) start = null;
    else {
      const s = parseTimeOfDay(b.started_time, "started_time");
      if (!s.ok) return invalid(s.error);
      start = s.value;
    }
  }
  if (has(b, "hours")) {
    const h = parseHours(b.hours, "hours");
    if (!h.ok) return invalid(h.error);
    minutes = h.value;
  }
  if (has(b, "ended_time") && b.ended_time !== null) {
    const e = parseTimeOfDay(b.ended_time, "ended_time");
    if (!e.ok) return invalid(e.error);
    if (start === null) return invalid("started_time is required with ended_time");
    if (e.value <= start) return invalid("ended_time must be after started_time");
    minutes = e.value - start;
  }
  // A start that would run past midnight with the new hours is dropped, keeping the duration.
  if (start !== null && start + minutes > 1440) start = null;
  const saved = await act(() =>
    saveEntry(ctx.slug, {
      id: row.ref,
      memberId: row.member_id,
      projectId,
      taskId,
      entryDate: date,
      minutes,
      note,
      startsAt: start === null ? undefined : zonedToUtc(date, start, ctx.timezone),
      endsAt: start === null ? undefined : zonedToUtc(date, start + minutes, ctx.timezone),
      asanaTaskGid: gid,
    }),
  );
  if (!saved.ok) return refusal(saved.error);
  await ctx.audit("time_entries", row.ref);
  const fresh = await entryByRef(ctx, row.ref);
  return fresh ? entryOut(ctx, fresh) : notFound();
}

export async function deleteTimeEntry(ctx: Ctx): Promise<Out> {
  const row = await entryParam(ctx);
  if (!row) return notFound();
  if (row.is_running) {
    if (row.member_id !== ctx.memberId) return refused("Only the person running a timer can discard it.");
    const done = await act(() => discardTimer(ctx.slug));
    if (!done.ok) return refusal(done.error);
    await ctx.audit("timers", null, { timer: "discarded" });
    return empty();
  }
  const done = await act(() => deleteEntry(ctx.slug, row.ref));
  if (!done.ok) return refusal(done.error);
  await ctx.audit("time_entries", row.ref, { deleted: true });
  return empty();
}

export async function deleteExternalReference(ctx: Ctx): Promise<Out> {
  const row = await entryParam(ctx);
  if (!row) return notFound();
  if (row.is_running) {
    if (row.member_id !== ctx.memberId) return refused("Only the person running a timer can change it.");
    const done = await act(() => updateTimer(ctx.slug, { projectId: row.project_id, taskId: row.task_id, note: row.note, asanaTaskGid: null }));
    if (!done.ok) return refusal(done.error);
    await ctx.audit("timers", null, { external_reference: "removed" });
    return empty();
  }
  const iso = (v: unknown) => (v === null || v === undefined ? undefined : v instanceof Date ? v.toISOString() : String(v));
  const done = await act(() =>
    saveEntry(ctx.slug, {
      id: row.ref,
      memberId: row.member_id,
      projectId: row.project_id,
      taskId: row.task_id,
      entryDate: String(row.spent_date).slice(0, 10),
      minutes: Number(row.minutes),
      note: row.note,
      startsAt: iso(row.starts_at),
      endsAt: iso(row.ends_at),
      asanaTaskGid: null,
    }),
  );
  if (!done.ok) return refusal(done.error);
  await ctx.audit("time_entries", row.ref, { external_reference: "removed" });
  return empty();
}

export async function restartTimeEntry(ctx: Ctx): Promise<Out> {
  const row = await entryParam(ctx);
  if (!row) return notFound();
  if (row.is_running) return invalid("This time entry is already running.");
  if (row.member_id !== ctx.memberId) return refused("A timer can only be restarted by the person whose entry it is.");
  const started = await act(() => startTimer(ctx.slug, { projectId: row.project_id, taskId: row.task_id, note: row.note, asanaTaskGid: row.asana_task_gid ?? undefined }));
  if (!started.ok) return refusal(started.error);
  await ctx.audit("timers", null, { timer: "restarted", from: row.ref });
  const [running] = await rows<{ ref: string }>(ctx, "hv_time_entries", { p_member: ctx.memberId, p_running: true, p_limit: 1 });
  const full = running ? await entryByRef(ctx, running.ref) : null;
  return full ? entryOut(ctx, full) : apiError(500, "The timer started but could not be read.");
}

export async function stopTimeEntry(ctx: Ctx): Promise<Out> {
  const row = await entryParam(ctx);
  if (!row) return notFound();
  if (!row.is_running) return invalid("This time entry is not running.");
  if (row.member_id !== ctx.memberId) return refused("Only the person running a timer can stop it.");
  const stopped = await act(() => stopTimer(ctx.slug));
  if (!stopped.ok) return refusal(stopped.error);
  const id = (stopped as { entry?: { id: string } }).entry?.id;
  await ctx.audit("time_entries", id ?? null, { timer: "stopped" });
  const full = id ? await entryByRef(ctx, id) : null;
  return full ? entryOut(ctx, full) : apiError(500, "The timer stopped but its entry could not be read.");
}

// --- Clients ----------------------------------------------------------------------------------

async function newestId(ctx: Ctx, table: string, match: Record<string, unknown>): Promise<string | null> {
  let q = ctx.db.from(table).select("id").eq("workspace_id", ctx.ws);
  for (const [k, v] of Object.entries(match)) q = q.eq(k, v as string);
  const { data } = await q.order("created_at", { ascending: false }).limit(1);
  return (data?.[0]?.id as string | undefined) ?? null;
}

const idOf = (r: unknown): string | null => {
  const id = (r as { id?: unknown }).id;
  return typeof id === "string" ? id : null;
};

/** Replies with an object read back through the matching GET handler, for the record just written. */
async function readBack(ctx: Ctx, kind: Parameters<typeof resolveId>[1], ref: string, param: string, reader: (c: Ctx) => Promise<Out>, status = 200): Promise<Out> {
  const { data } = await ctx.db.from("api_ids").select("int_id").eq("workspace_id", ctx.ws).eq("kind", kind).eq("ref", ref).limit(1);
  const n = data?.[0]?.int_id;
  if (n === undefined) return apiError(500, "The change was saved but could not be read back.");
  const out = await reader({ ...ctx, params: { ...ctx.params, [param]: String(n) } });
  return status === 201 && out.status === 200 ? { ...out, status: 201 } : out;
}

export async function createClientHandler(ctx: Ctx): Promise<Out> {
  const name = parseString(ctx.body.name, "name", 200);
  if (!name.ok) return invalid(name.error);
  const made = await act(() => createClient(ctx.slug, name.value));
  if (!made.ok) return refusal(made.error);
  const id = idOf(made) ?? (await newestId(ctx, "clients", { name: name.value }));
  if (!id) return apiError(500, "The client was saved but could not be read back.");
  if (has(ctx.body, "is_active")) {
    const a = parseBool(ctx.body.is_active, "is_active");
    if (a.ok && !a.value) await act(() => setClientActive(ctx.slug, id, false));
  }
  await ctx.audit("clients", id);
  return readBack(ctx, "client", id, "client_id", readClient, 201);
}

export async function updateClientHandler(ctx: Ctx): Promise<Out> {
  const hit = await resolveId(ctx, "client", ctx.params.client_id);
  if (!hit) return notFound();
  if (has(ctx.body, "name")) {
    const name = parseString(ctx.body.name, "name", 200);
    if (!name.ok) return invalid(name.error);
    const done = await act(() => updateClient(ctx.slug, hit.ref, name.value));
    if (!done.ok) return refusal(done.error);
  }
  if (has(ctx.body, "is_active")) {
    const a = parseBool(ctx.body.is_active, "is_active");
    if (!a.ok) return invalid(a.error);
    const done = await act(() => setClientActive(ctx.slug, hit.ref, a.value));
    if (!done.ok) return refusal(done.error);
  }
  await ctx.audit("clients", hit.ref);
  return readBack(ctx, "client", hit.ref, "client_id", readClient);
}

// --- Projects ---------------------------------------------------------------------------------

const dollars = (cents: number | string | null) => (cents === null || cents === undefined ? "" : (Number(cents) / 100).toFixed(2));
const hoursText = (minutes: number | null) => (minutes === null || minutes === undefined ? "" : String(Math.round((Number(minutes) / 60) * 100) / 100));

export async function createProjectHandler(ctx: Ctx): Promise<Out> {
  const b = ctx.body;
  const missing = requireFields(b, ["client_id", "name", "is_billable", "bill_by", "budget_by"]);
  if (missing) return missing;
  const client = await idFor(ctx, "client", b.client_id, "client_id");
  if (!client.ok) return client.out;
  const name = parseString(b.name, "name", 200);
  if (!name.ok) return invalid(name.error);
  const billable = parseBool(b.is_billable, "is_billable");
  if (!billable.ok) return invalid(billable.error);
  const fixed = has(b, "is_fixed_fee") ? parseBool(b.is_fixed_fee, "is_fixed_fee") : { ok: true as const, value: false };
  if (!fixed.ok) return invalid(fixed.error);
  const type = !billable.value ? "internal" : fixed.value ? "fixed_fee" : "hourly";
  let fee = "";
  if (has(b, "fee") && b.fee !== null && type === "fixed_fee") {
    const f = parseMoney(b.fee, "fee");
    if (!f.ok) return invalid(f.error);
    fee = (f.value / 100).toFixed(2);
  }
  let budgetHours = "";
  if (has(b, "budget") && b.budget !== null && b.budget_by !== "none") {
    const h = parseMoney(b.budget, "budget");
    if (!h.ok) return invalid(h.error);
    budgetHours = String(h.value / 100);
  }
  const dates: { startsOn?: string; endsOn?: string } = {};
  for (const key of ["starts_on", "ends_on"] as const) {
    if (has(b, key) && b[key] !== null) {
      const d = parseDate(b[key], key);
      if (!d.ok) return invalid(d.error);
      dates[key === "starts_on" ? "startsOn" : "endsOn"] = d.value;
    }
  }
  const made = await act(() =>
    createProject(ctx.slug, { type, clientId: client.ref, name: name.value, openToAll: false, fee, budgetHours, budgetSource: "set", ...dates }),
  );
  if (!made.ok) return refusal(made.error);
  const id = idOf(made) ?? (await newestId(ctx, "projects", { name: name.value, client_id: client.ref }));
  if (!id) return apiError(500, "The project was saved but could not be read back.");
  if (has(b, "is_active")) {
    const a = parseBool(b.is_active, "is_active");
    if (a.ok && !a.value) await act(() => archiveProject(ctx.slug, id, true));
  }
  await ctx.audit("projects", id);
  return readBack(ctx, "project", id, "project_id", readProject, 201);
}

export async function updateProjectHandler(ctx: Ctx): Promise<Out> {
  const current = await projectParam(ctx);
  if (!current) return notFound();
  const b = ctx.body;
  const fields = ["client_id", "name", "budget", "fee", "starts_on", "ends_on"];
  if (fields.some((k) => has(b, k))) {
    // Unchanged fields are sent back as the database holds them, read with the person's own
    // client; a person who may edit the project may also read its fee (app.can_edit_project).
    const input: Record<string, unknown> = {
      clientId: current.client_id,
      name: current.name,
      openToAll: current.open_to_all,
      fee: dollars(current.fee_cents),
      budgetHours: current.budget_monthly ? "" : hoursText(current.budget_minutes),
      budgetSource: "set",
      startsOn: current.starts_on ? String(current.starts_on).slice(0, 10) : "",
      endsOn: current.ends_on ? String(current.ends_on).slice(0, 10) : "",
    };
    if (!current.can_see_money && (current.type === "fixed_fee" || current.type === "hourly")) return refused();
    if (has(b, "client_id")) {
      const c = await idFor(ctx, "client", b.client_id, "client_id");
      if (!c.ok) return c.out;
      input.clientId = c.ref;
    }
    if (has(b, "name")) {
      const n = parseString(b.name, "name", 200);
      if (!n.ok) return invalid(n.error);
      input.name = n.value;
    }
    if (has(b, "fee")) {
      if (b.fee === null) input.fee = "";
      else {
        const f = parseMoney(b.fee, "fee");
        if (!f.ok) return invalid(f.error);
        input.fee = (f.value / 100).toFixed(2);
      }
    }
    if (has(b, "budget")) {
      if (b.budget === null) input.budgetHours = "";
      else {
        const h = parseMoney(b.budget, "budget");
        if (!h.ok) return invalid(h.error);
        input.budgetHours = String(h.value / 100);
      }
    }
    for (const key of ["starts_on", "ends_on"] as const) {
      if (has(b, key)) {
        if (b[key] === null) input[key === "starts_on" ? "startsOn" : "endsOn"] = "";
        else {
          const d = parseDate(b[key], key);
          if (!d.ok) return invalid(d.error);
          input[key === "starts_on" ? "startsOn" : "endsOn"] = d.value;
        }
      }
    }
    const done = await act(() => updateProject(ctx.slug, current.id, input as unknown as Parameters<typeof updateProject>[2]));
    if (!done.ok) return refusal(done.error);
  }
  if (has(b, "is_active")) {
    const a = parseBool(b.is_active, "is_active");
    if (!a.ok) return invalid(a.error);
    const done = await act(() => archiveProject(ctx.slug, current.id, !a.value));
    if (!done.ok) return refusal(done.error);
  }
  await ctx.audit("projects", current.id);
  return readBack(ctx, "project", current.id, "project_id", readProject);
}

// --- Assignments ------------------------------------------------------------------------------

async function projectMembers(ctx: Ctx, projectId: string): Promise<{ memberId: string; isManager: boolean; rateCents: number | null }[]> {
  const [{ data: members }, { data: rates }] = await Promise.all([
    ctx.db.from("project_members").select("member_id, is_manager").eq("workspace_id", ctx.ws).eq("project_id", projectId),
    ctx.db.from("project_member_rates").select("member_id, rate_cents").eq("workspace_id", ctx.ws).eq("project_id", projectId),
  ]);
  const rateBy = new Map((rates ?? []).map((r) => [r.member_id as string, r.rate_cents as number]));
  return (members ?? []).map((m) => ({ memberId: m.member_id as string, isManager: m.is_manager === true, rateCents: rateBy.get(m.member_id as string) ?? null }));
}

function assignmentRate(b: Record<string, unknown>, current: number | null): { ok: true; cents: number | null } | { ok: false; out: Out } {
  if (has(b, "use_default_rates")) {
    const u = parseBool(b.use_default_rates, "use_default_rates");
    if (!u.ok) return { ok: false, out: invalid(u.error) };
    if (u.value) return { ok: true, cents: null };
  }
  if (has(b, "hourly_rate") && b.hourly_rate !== null) {
    const m = parseMoney(b.hourly_rate, "hourly_rate");
    if (!m.ok) return { ok: false, out: invalid(m.error) };
    if (b.use_default_rates === false || b.use_default_rates === "false" || current !== null) return { ok: true, cents: m.value };
  }
  return { ok: true, cents: current };
}

export async function createUserAssignment(ctx: Ctx): Promise<Out> {
  const project = await projectParam(ctx);
  if (!project) return notFound();
  const missing = requireFields(ctx.body, ["user_id"]);
  if (missing) return missing;
  const user = await idFor(ctx, "user", ctx.body.user_id, "user_id");
  if (!user.ok) return user.out;
  const list = await projectMembers(ctx, project.id);
  if (list.some((m) => m.memberId === user.ref)) return invalid("That person is already assigned to the project.");
  const pm = has(ctx.body, "is_project_manager") ? parseBool(ctx.body.is_project_manager, "is_project_manager") : { ok: true as const, value: false };
  if (!pm.ok) return invalid(pm.error);
  const rate = assignmentRate(ctx.body, null);
  if (!rate.ok) return rate.out;
  const done = await act(() => setProjectMembers(ctx.slug, project.id, [...list, { memberId: user.ref, isManager: pm.value, rateCents: rate.cents }]));
  if (!done.ok) return refusal(done.error);
  await ctx.audit("project_members", project.id, { member: user.ref });
  const { data } = await ctx.db.from("api_ids").select("int_id").eq("workspace_id", ctx.ws).eq("kind", "user_assignment").eq("ref", project.id).eq("ref2", user.ref).maybeSingle();
  if (!data) return apiError(500, "The assignment was saved but could not be read back.");
  const out = await readUserAssignment({ ...ctx, params: { ...ctx.params, user_assignment_id: String(data.int_id) } });
  return out.status === 200 ? { ...out, status: 201 } : out;
}

export async function updateUserAssignment(ctx: Ctx): Promise<Out> {
  const a = await findUserAssignment(ctx);
  if (!a) return notFound();
  const list = await projectMembers(ctx, a.project_id);
  const me = list.find((m) => m.memberId === a.member_id);
  if (!me) return notFound();
  if (has(ctx.body, "is_project_manager")) {
    const pm = parseBool(ctx.body.is_project_manager, "is_project_manager");
    if (!pm.ok) return invalid(pm.error);
    me.isManager = pm.value;
  }
  const rate = assignmentRate(ctx.body, me.rateCents);
  if (!rate.ok) return rate.out;
  me.rateCents = rate.cents;
  const done = await act(() => setProjectMembers(ctx.slug, a.project_id, list));
  if (!done.ok) return refusal(done.error);
  await ctx.audit("project_members", a.project_id, { member: a.member_id });
  return readUserAssignment(ctx);
}

export async function deleteUserAssignment(ctx: Ctx): Promise<Out> {
  const a = await findUserAssignment(ctx);
  if (!a) return notFound();
  const list = await projectMembers(ctx, a.project_id);
  const done = await act(() => setProjectMembers(ctx.slug, a.project_id, list.filter((m) => m.memberId !== a.member_id)));
  if (!done.ok) return refusal(done.error);
  await ctx.audit("project_members", a.project_id, { member: a.member_id, removed: true });
  return empty();
}

async function projectTasks(ctx: Ctx, projectId: string): Promise<{ taskId: string; billable: boolean }[]> {
  const list = await rows<TaskAssignmentRow>(ctx, "hv_task_assignments");
  return list.filter((t) => t.project_id === projectId).map((t) => ({ taskId: t.task_id, billable: t.billable }));
}

export async function createTaskAssignment(ctx: Ctx): Promise<Out> {
  const project = await projectParam(ctx);
  if (!project) return notFound();
  const missing = requireFields(ctx.body, ["task_id"]);
  if (missing) return missing;
  const task = await idFor(ctx, "task", ctx.body.task_id, "task_id");
  if (!task.ok) return task.out;
  const list = await projectTasks(ctx, project.id);
  if (list.some((t) => t.taskId === task.ref)) return invalid("That task is already on the project.");
  let billable: boolean;
  if (has(ctx.body, "billable")) {
    const p = parseBool(ctx.body.billable, "billable");
    if (!p.ok) return invalid(p.error);
    billable = p.value;
  } else {
    const { data } = await ctx.db.from("tasks").select("billable_default").eq("id", task.ref).maybeSingle();
    billable = data?.billable_default === true;
  }
  const done = await act(() => setProjectTasks(ctx.slug, project.id, [...list, { taskId: task.ref, billable }]));
  if (!done.ok) return refusal(done.error);
  await ctx.audit("project_tasks", project.id, { task: task.ref });
  const { data } = await ctx.db.from("api_ids").select("int_id").eq("workspace_id", ctx.ws).eq("kind", "task_assignment").eq("ref", project.id).eq("ref2", task.ref).maybeSingle();
  if (!data) return apiError(500, "The task was added but could not be read back.");
  const out = await readTaskAssignment({ ...ctx, params: { ...ctx.params, task_assignment_id: String(data.int_id) } });
  return out.status === 200 ? { ...out, status: 201 } : out;
}

export async function updateTaskAssignment(ctx: Ctx): Promise<Out> {
  const a = await findTaskAssignment(ctx);
  if (!a) return notFound();
  if (has(ctx.body, "billable")) {
    const p = parseBool(ctx.body.billable, "billable");
    if (!p.ok) return invalid(p.error);
    const list = (await projectTasks(ctx, a.project_id)).map((t) => (t.taskId === a.task_id ? { ...t, billable: p.value } : t));
    const done = await act(() => setProjectTasks(ctx.slug, a.project_id, list));
    if (!done.ok) return refusal(done.error);
    await ctx.audit("project_tasks", a.project_id, { task: a.task_id });
  }
  return readTaskAssignment(ctx);
}

export async function deleteTaskAssignment(ctx: Ctx): Promise<Out> {
  const a = await findTaskAssignment(ctx);
  if (!a) return notFound();
  const { count } = await ctx.db
    .from("time_entries")
    .select("id", { count: "exact", head: true })
    .eq("workspace_id", ctx.ws)
    .eq("project_id", a.project_id)
    .eq("task_id", a.task_id);
  if ((count ?? 0) > 0) return invalid("The project has time entries on this task, so it cannot be removed.");
  const list = (await projectTasks(ctx, a.project_id)).filter((t) => t.taskId !== a.task_id);
  const done = await act(() => setProjectTasks(ctx.slug, a.project_id, list));
  if (!done.ok) return refusal(done.error);
  await ctx.audit("project_tasks", a.project_id, { task: a.task_id, removed: true });
  return empty();
}

// --- Tasks ------------------------------------------------------------------------------------

async function clientWorkGroup(ctx: Ctx): Promise<string | null> {
  const { data } = await ctx.db.from("task_groups").select("id, kind").eq("workspace_id", ctx.ws).order("sort_order");
  const list = data ?? [];
  return ((list.find((g) => g.kind === "client_work") ?? list[0])?.id as string | undefined) ?? null;
}

export async function createTaskHandler(ctx: Ctx): Promise<Out> {
  const name = parseString(ctx.body.name, "name", 80);
  if (!name.ok) return invalid(name.error);
  const billable = has(ctx.body, "billable_by_default") ? parseBool(ctx.body.billable_by_default, "billable_by_default") : { ok: true as const, value: true };
  if (!billable.ok) return invalid(billable.error);
  const groupId = await clientWorkGroup(ctx);
  if (!groupId) return invalid("The workspace has no task group. Add one in the app first.");
  const made = await act(() => createTask(ctx.slug, { name: name.value, description: "", groupId, billableDefault: billable.value }));
  if (!made.ok) return refusal(made.error);
  const id = idOf(made) ?? (await newestId(ctx, "tasks", { name: name.value }));
  if (!id) return apiError(500, "The task was saved but could not be read back.");
  if (has(ctx.body, "is_active")) {
    const a = parseBool(ctx.body.is_active, "is_active");
    if (a.ok && !a.value) await act(() => archiveTask(ctx.slug, id, true));
  }
  await ctx.audit("tasks", id);
  return readBack(ctx, "task", id, "task_id", readTask, 201);
}

export async function updateTaskHandler(ctx: Ctx): Promise<Out> {
  const hit = await resolveId(ctx, "task", ctx.params.task_id);
  if (!hit) return notFound();
  if (has(ctx.body, "name") || has(ctx.body, "billable_by_default")) {
    const { data: t } = await ctx.db.from("tasks").select("name, description, group_id, billable_default").eq("id", hit.ref).maybeSingle();
    if (!t) return notFound();
    const input = { name: t.name as string, description: (t.description as string | null) ?? "", groupId: t.group_id as string, billableDefault: t.billable_default === true };
    if (has(ctx.body, "name")) {
      const n = parseString(ctx.body.name, "name", 80);
      if (!n.ok) return invalid(n.error);
      input.name = n.value;
    }
    if (has(ctx.body, "billable_by_default")) {
      const p = parseBool(ctx.body.billable_by_default, "billable_by_default");
      if (!p.ok) return invalid(p.error);
      input.billableDefault = p.value;
    }
    const done = await act(() => updateTask(ctx.slug, hit.ref, input));
    if (!done.ok) return refusal(done.error);
  }
  if (has(ctx.body, "is_active")) {
    const a = parseBool(ctx.body.is_active, "is_active");
    if (!a.ok) return invalid(a.error);
    const done = await act(() => archiveTask(ctx.slug, hit.ref, !a.value));
    if (!done.ok) return refusal(done.error);
  }
  await ctx.audit("tasks", hit.ref);
  return readBack(ctx, "task", hit.ref, "task_id", readTask);
}

// --- People, rates and roles ------------------------------------------------------------------

function roleFrom(value: unknown): { ok: true; role: "admin" | "manager" | "member" | null } | { ok: false; out: Out } {
  if (value === undefined || value === null) return { ok: true, role: null };
  if (!Array.isArray(value) || value.length > 10) return { ok: false, out: invalid("access_roles must be an array") };
  const names = value.map((v) => String(v).trim().toLowerCase());
  if (names.includes("administrator")) return { ok: true, role: "admin" };
  if (names.some((n) => n === "manager" || n === "project_manager" || n === "executive_manager")) return { ok: true, role: "manager" };
  if (names.length === 0 || names.includes("member")) return { ok: true, role: "member" };
  return { ok: false, out: invalid("access_roles must be administrator, manager or member") };
}

function capacityHours(value: unknown): { ok: true; hours: string | null } | { ok: false; out: Out } {
  if (value === undefined || value === null) return { ok: true, hours: null };
  const id = parseId(value, "weekly_capacity");
  if (!id.ok && value !== 0 && value !== "0") return { ok: false, out: invalid("weekly_capacity must be whole seconds") };
  const seconds = id.ok ? id.value : 0;
  if (seconds > 168 * 3600) return { ok: false, out: invalid("weekly_capacity must be at most 168 hours") };
  return { ok: true, hours: String(Math.round((seconds / 3600) * 100) / 100) };
}

export async function createUser(ctx: Ctx): Promise<Out> {
  // Harvest checks the email first: an empty body is "Email can't be blank".
  const email = parseString(ctx.body.email, "email", 254);
  if (!email.ok) return invalid(email.error);
  const first = parseString(ctx.body.first_name, "first_name", 60);
  if (!first.ok) return invalid(first.error);
  const last = parseString(ctx.body.last_name ?? "", "last_name", 60, { allowEmpty: true });
  if (!last.ok) return invalid(last.error);
  const role = roleFrom(ctx.body.access_roles);
  if (!role.ok) return role.out;
  const cap = capacityHours(ctx.body.weekly_capacity);
  if (!cap.ok) return cap.out;
  const name = `${first.value} ${last.value}`.trim();
  const made = await act(() => inviteMember(ctx.slug, email.value, name, role.role ?? "member"));
  if (!made.ok) return refusal(made.error);
  const id = idOf(made) ?? (await newestId(ctx, "members", { email: email.value.toLowerCase() }));
  if (!id) return apiError(500, "The person was added but could not be read back.");
  if (cap.hours !== null) await act(() => updateMember(ctx.slug, id, { name, role: role.role ?? "member", weeklyHours: cap.hours! }));
  await ctx.audit("members", id);
  return readBack(ctx, "user", id, "user_id", readUser, 201);
}

export async function updateUser(ctx: Ctx): Promise<Out> {
  const hit = await resolveId(ctx, "user", ctx.params.user_id);
  if (!hit) return notFound();
  const current = (await rows<UserRow>(ctx, "hv_users")).find((u) => u.id === hit.ref);
  if (!current) return notFound();
  const b = ctx.body;
  if (["first_name", "last_name", "weekly_capacity", "access_roles"].some((k) => has(b, k))) {
    const parts = splitName(current.name);
    let first = parts.first_name;
    let last = parts.last_name;
    if (has(b, "first_name")) {
      const f = parseString(b.first_name, "first_name", 60);
      if (!f.ok) return invalid(f.error);
      first = f.value;
    }
    if (has(b, "last_name")) {
      const l = parseString(b.last_name ?? "", "last_name", 60, { allowEmpty: true });
      if (!l.ok) return invalid(l.error);
      last = l.value;
    }
    const role = roleFrom(b.access_roles);
    if (!role.ok) return role.out;
    const cap = capacityHours(b.weekly_capacity);
    if (!cap.ok) return cap.out;
    // An owner stays an owner unless access_roles names another role.
    const nextRole = role.role ?? current.role;
    const done = await act(() =>
      updateMember(ctx.slug, hit.ref, {
        name: `${first} ${last}`.trim(),
        role: nextRole,
        weeklyHours: cap.hours ?? String(Math.round((Number(current.weekly_capacity_minutes) / 60) * 100) / 100),
      }),
    );
    if (!done.ok) return refusal(done.error);
  }
  if (has(b, "is_active")) {
    const a = parseBool(b.is_active, "is_active");
    if (!a.ok) return invalid(a.error);
    const done = await act(() => archiveMember(ctx.slug, hit.ref, !a.value));
    if (!done.ok) return refusal(done.error);
  }
  await ctx.audit("members", hit.ref);
  return readBack(ctx, "user", hit.ref, "user_id", readUser);
}

export async function createBillableRate(ctx: Ctx): Promise<Out> {
  const hit = await resolveId(ctx, "user", ctx.params.user_id);
  if (!hit) return notFound();
  if (!isAdminUp(ctx.role)) return refused();
  const amount = parseMoney(ctx.body.amount, "amount");
  if (!amount.ok) return invalid(amount.error);
  if (!has(ctx.body, "start_date")) return invalid("start_date is required: rates are kept from a date.");
  const start = parseDate(ctx.body.start_date, "start_date");
  if (!start.ok) return invalid(start.error);
  const done = await act(() => addMemberRate(ctx.slug, hit.ref, "billable", amount.value, start.value));
  if (!done.ok) return refusal(done.error);
  const { data } = await ctx.db
    .from("member_rates")
    .select("id")
    .eq("workspace_id", ctx.ws)
    .eq("member_id", hit.ref)
    .eq("kind", "billable")
    .eq("effective_from", start.value)
    .maybeSingle();
  await ctx.audit("member_rates", (data?.id as string) ?? null);
  if (!data) return apiError(500, "The rate was saved but could not be read back.");
  if (!ctx.grants.rates) return { status: 201, body: {} };
  return readBack(ctx, "billable_rate", data.id as string, "billable_rate_id", readBillableRate, 201);
}

export async function createRole(ctx: Ctx): Promise<Out> {
  const name = parseString(ctx.body.name, "name", 60);
  if (!name.ok) return invalid(name.error);
  const ids = has(ctx.body, "user_ids") ? parseIdList(ctx.body.user_ids, "user_ids") : { ok: true as const, value: [] as number[] };
  if (!ids.ok) return invalid(ids.error);
  const memberIds: string[] = [];
  for (const n of ids.value) {
    const u = await resolveId(ctx, "user", n);
    if (!u) return invalid(`user_ids: ${n} was not found`);
    memberIds.push(u.ref);
  }
  const made = await act(() => createTeam(ctx.slug, { name: name.value, memberIds }));
  if (!made.ok) return refusal(made.error);
  const id = idOf(made) ?? (await newestId(ctx, "teams", { name: name.value }));
  if (!id) return apiError(500, "The role was saved but could not be read back.");
  await ctx.audit("teams", id);
  return readBack(ctx, "role", id, "role_id", readRole, 201);
}

export async function updateRole(ctx: Ctx): Promise<Out> {
  const hit = await resolveId(ctx, "role", ctx.params.role_id);
  if (!hit) return notFound();
  const current = (await rows<RoleRow>(ctx, "hv_roles")).find((r) => r.id === hit.ref && r.is_active);
  if (!current) return notFound();
  if (has(ctx.body, "name")) {
    const name = parseString(ctx.body.name, "name", 60);
    if (!name.ok) return invalid(name.error);
    const { data: t } = await ctx.db.from("teams").select("color").eq("id", hit.ref).maybeSingle();
    const done = await act(() => updateTeam(ctx.slug, hit.ref, { name: name.value, color: Number(t?.color ?? 1) }));
    if (!done.ok) return refusal(done.error);
  }
  if (has(ctx.body, "user_ids")) {
    const ids = parseIdList(ctx.body.user_ids, "user_ids");
    if (!ids.ok) return invalid(ids.error);
    const wanted: string[] = [];
    for (const n of ids.value) {
      const u = await resolveId(ctx, "user", n);
      if (!u) return invalid(`user_ids: ${n} was not found`);
      wanted.push(u.ref);
    }
    const { data: now } = await ctx.db.from("team_members").select("member_id").eq("team_id", hit.ref);
    const have = new Set((now ?? []).map((r) => r.member_id as string));
    const add = wanted.filter((m) => !have.has(m));
    if (add.length) {
      const done = await act(() => addTeamMembers(ctx.slug, hit.ref, add));
      if (!done.ok) return refusal(done.error);
    }
    for (const m of [...have].filter((m) => !wanted.includes(m))) {
      const done = await act(() => removeTeamMember(ctx.slug, hit.ref, m));
      if (!done.ok) return refusal(done.error);
    }
  }
  await ctx.audit("teams", hit.ref);
  return readBack(ctx, "role", hit.ref, "role_id", readRole);
}

export async function deleteRole(ctx: Ctx): Promise<Out> {
  const hit = await resolveId(ctx, "role", ctx.params.role_id);
  if (!hit) return notFound();
  const done = await act(() => archiveTeam(ctx.slug, hit.ref, true));
  if (!done.ok) return refusal(done.error);
  await ctx.audit("teams", hit.ref, { archived: true });
  return empty();
}


// --- The token's own person, and deleting people ---------------------------------------------------

/**
 * PATCH (or PUT) /users/me: the same update as /users/{id} for the token's own person. The fields a
 * person may change and who may change them are the app's: an owner or admin edits people,
 * themselves included; other roles cannot hold people:write, so their tokens are refused (403).
 */
export async function updateMe(ctx: Ctx): Promise<Out> {
  const { data } = await ctx.db.from("api_ids").select("int_id").eq("workspace_id", ctx.ws).eq("kind", "user").eq("ref", ctx.memberId).maybeSingle();
  if (!data) return notFound();
  return updateUser({ ...ctx, params: { ...ctx.params, user_id: String(data.int_id) } });
}

/**
 * DELETE /users/{id}: as in Harvest, only a person with no time entries can be deleted; anyone else
 * is archived with is_active false instead. The removal runs through the app's own Remove person
 * (keeping nothing, since there is nothing to keep), with its rules on owners and the last owner.
 */
export async function deleteUser(ctx: Ctx): Promise<Out> {
  const hit = await resolveId(ctx, "user", ctx.params.user_id);
  if (!hit) return notFound();
  if (!isAdminUp(ctx.role)) return refused();
  const { data: summary, error } = await ctx.db.rpc("member_removal_summary", { ws: ctx.ws, member: hit.ref });
  if (error) return refusal(error.message);
  const entries = Number((summary as { entries?: unknown } | null)?.entries ?? 0);
  if (entries > 0) return invalid("This user has tracked time and cannot be deleted. Archive them with is_active false instead.");
  const done = await act(() => removeMember(ctx.slug, hit.ref, "keep"));
  if (!done.ok) return refusal(done.error);
  await ctx.audit("members", hit.ref, { removed: true });
  return empty();
}

// --- Client contacts -------------------------------------------------------------------------------

type ContactInput = { name: string; email: string; title: string; phone: string };

/** Reads first_name, last_name, title, email and a phone from the body onto `base`. */
function contactInput(body: Record<string, unknown>, base: ContactInput, current?: { first: string; last: string }): { ok: true; value: ContactInput } | { ok: false; out: Out } {
  const out = { ...base };
  let first = current?.first ?? "";
  let last = current?.last ?? "";
  for (const [key, max] of [["first_name", 100], ["last_name", 100], ["title", 200], ["email", 254], ["phone_office", 50], ["phone_mobile", 50]] as const) {
    if (!has(body, key)) continue;
    const v = parseString(body[key] ?? "", key, max, { allowEmpty: key !== "first_name" && key !== "email" });
    if (!v.ok) return { ok: false, out: invalid(v.error) };
    if (key === "first_name") first = v.value;
    else if (key === "last_name") last = v.value;
    else if (key === "title") out.title = v.value;
    else if (key === "email") out.email = v.value;
    // One phone number per contact: the office number, else the mobile one.
    else if (key === "phone_office" || (key === "phone_mobile" && !has(body, "phone_office"))) out.phone = v.value;
  }
  out.name = [first, last].filter(Boolean).join(" ");
  return { ok: true, value: out };
}

export async function createContact(ctx: Ctx): Promise<Out> {
  const missing = requireFields(ctx.body, ["client_id", "first_name"]);
  if (missing) return missing;
  const client = await idFor(ctx, "client", ctx.body.client_id, "client_id");
  if (!client.ok) return client.out;
  // The app sends invoices to contacts by email, so it needs one; Harvest does not.
  const email = requireFields(ctx.body, ["email"]);
  if (email) return email;
  const input = contactInput(ctx.body, { name: "", email: "", title: "", phone: "" });
  if (!input.ok) return input.out;
  const made = await act(() => saveClientContact(ctx.slug, { clientId: client.ref, ...input.value }));
  if (!made.ok) return refusal(made.error);
  // The action ends with refresh(), which throws outside a Server Action; the row is found by its
  // client and email, which are unique together.
  const id = idOf(made) ?? (await newestId(ctx, "client_contacts", { client_id: client.ref, email: input.value.email }));
  if (!id) return apiError(500, "The contact was saved but could not be read back.");
  await ctx.audit("client_contacts", id);
  return readBack(ctx, "contact", id, "contact_id", readContact, 201);
}

export async function updateContact(ctx: Ctx): Promise<Out> {
  const hit = await resolveId(ctx, "contact", ctx.params.contact_id);
  if (!hit) return notFound();
  const row = (await rows<ContactRow>(ctx, "hv_contacts")).find((c) => c.id === hit.ref);
  if (!row) return notFound();
  const parts = splitName(row.name);
  const input = contactInput(ctx.body, { name: row.name, email: row.email, title: row.title, phone: row.phone }, { first: parts.first_name, last: parts.last_name });
  if (!input.ok) return input.out;
  const done = await act(() => saveClientContact(ctx.slug, { id: row.id, clientId: row.client_id, ...input.value }));
  if (!done.ok) return refusal(done.error);
  await ctx.audit("client_contacts", row.id);
  return readContact(ctx);
}

export async function deleteContact(ctx: Ctx): Promise<Out> {
  const hit = await resolveId(ctx, "contact", ctx.params.contact_id);
  if (!hit) return notFound();
  const done = await act(() => deleteClientContact(ctx.slug, hit.ref));
  if (!done.ok) return refusal(done.error);
  await ctx.audit("client_contacts", hit.ref, { removed: true });
  return empty();
}
