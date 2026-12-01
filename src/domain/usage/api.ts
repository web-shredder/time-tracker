// The usage API's request body: parsing and name resolution. Pure functions, so every error message
// is tested. A body is one entry object, an array of entries, or { "entries": [...] }, at most
// MAX_BATCH entries. Each entry names its project by id or by exact client and project names, its
// task by id or exact name, and may name the person by email.

import { isAsanaGid } from "../asana/tasks";

export const MAX_BATCH = 500;

export type UsageItem = {
  project_id?: unknown;
  client?: unknown;
  project?: unknown;
  task_id?: unknown;
  task?: unknown;
  model?: unknown;
  provider?: unknown;
  input_tokens?: unknown;
  output_tokens?: unknown;
  cached_input_tokens?: unknown;
  requests?: unknown;
  date?: unknown;
  person_email?: unknown;
  agent_name?: unknown;
  note?: unknown;
  asana_task_gid?: unknown;
  asana_task_name?: unknown;
  external_id?: unknown;
};

export type LookupProject = {
  id: string;
  name: string;
  clientName: string;
  tasks: { id: string; name: string }[];
};

export type Lookup = {
  projects: LookupProject[];
  members: { id: string; email: string }[];
};

export type ResolvedUsage = {
  project_id: string;
  task_id: string;
  entry_date: string;
  model: string;
  provider: string;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
  requests: number;
  member_id: string | null;
  agent_name: string | null;
  note: string;
  asana_task_gid: string | null;
  asana_task_name: string | null;
  external_id: string | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TOKENS = 100_000_000_000;

/** The entries of a request body, or an error for the whole request. */
export function parseBody(body: unknown): { ok: true; items: UsageItem[] } | { ok: false; error: string } {
  let items: unknown;
  if (Array.isArray(body)) items = body;
  else if (body && typeof body === "object" && Array.isArray((body as { entries?: unknown }).entries)) items = (body as { entries: unknown[] }).entries;
  else if (body && typeof body === "object") items = [body];
  else return { ok: false, error: "Send a JSON object, an array of objects, or { \"entries\": [...] }." };
  const list = items as unknown[];
  if (list.length === 0) return { ok: false, error: "Send at least one entry." };
  if (list.length > MAX_BATCH) return { ok: false, error: `Send at most ${MAX_BATCH} entries per request. This request has ${list.length}.` };
  if (!list.every((x) => x && typeof x === "object" && !Array.isArray(x))) return { ok: false, error: "Each entry must be a JSON object." };
  return { ok: true, items: list as UsageItem[] };
}

const fold = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

function count(v: unknown, field: string, min = 0): { ok: true; n: number } | { ok: false; error: string } {
  if (v === undefined || v === null) return { ok: true, n: min === 1 ? 1 : 0 };
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > MAX_TOKENS) {
    return { ok: false, error: `${field} must be a whole number from ${min}${field === "requests" ? "" : " up"}.` };
  }
  return { ok: true, n: v };
}

function isRealDate(s: string): boolean {
  if (!DATE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** One entry with its names turned into ids, or a sentence that says what to fix. */
export function resolveItem(item: UsageItem, lookup: Lookup, today: string): { ok: true; row: ResolvedUsage } | { ok: false; error: string } {
  // Project.
  let project: LookupProject | undefined;
  const pid = text(item.project_id);
  if (pid) {
    if (!UUID.test(pid)) return { ok: false, error: "project_id is not a project id." };
    project = lookup.projects.find((p) => p.id === pid);
    if (!project) return { ok: false, error: "No project with that project_id in this workspace." };
  } else {
    const client = text(item.client);
    const name = text(item.project);
    if (!client || !name) return { ok: false, error: "Name the project with project_id, or with client and project." };
    const sameClient = lookup.projects.filter((p) => fold(p.clientName) === fold(client));
    if (sameClient.length === 0) return { ok: false, error: `No client named "${client}" has an active project you can post to.` };
    const matches = sameClient.filter((p) => fold(p.name) === fold(name));
    if (matches.length === 0) {
      const names = sameClient.slice(0, 5).map((p) => `"${p.name}"`).join(", ");
      return { ok: false, error: `Client "${client}" has no project named "${name}". Its projects: ${names}.` };
    }
    if (matches.length > 1) return { ok: false, error: `Client "${client}" has ${matches.length} projects named "${name}". Use project_id.` };
    project = matches[0];
  }

  // Task.
  let taskId: string;
  const tid = text(item.task_id);
  const tname = text(item.task);
  if (tid) {
    if (!project.tasks.some((t) => t.id === tid)) return { ok: false, error: `task_id is not a task of project "${project.name}".` };
    taskId = tid;
  } else if (tname) {
    const t = project.tasks.filter((x) => fold(x.name) === fold(tname));
    if (t.length !== 1) {
      const names = project.tasks.slice(0, 8).map((x) => `"${x.name}"`).join(", ");
      return { ok: false, error: `Project "${project.name}" has no task named "${tname}". Its tasks: ${names}.` };
    }
    taskId = t[0].id;
  } else {
    return { ok: false, error: "Name the task with task_id or task." };
  }

  const model = text(item.model);
  if (!model || model.length > 200) return { ok: false, error: "model is required (up to 200 characters), such as \"claude-sonnet-5.5\"." };
  const input = count(item.input_tokens, "input_tokens");
  if (!input.ok) return input;
  const output = count(item.output_tokens, "output_tokens");
  if (!output.ok) return output;
  const cached = count(item.cached_input_tokens, "cached_input_tokens");
  if (!cached.ok) return cached;
  if (input.n + output.n + cached.n === 0) return { ok: false, error: "Send at least one token: input_tokens, output_tokens or cached_input_tokens." };
  const requests = count(item.requests, "requests", 1);
  if (!requests.ok) return requests;

  let date = today;
  if (item.date !== undefined && item.date !== null) {
    if (typeof item.date !== "string" || !isRealDate(item.date)) return { ok: false, error: "date must be a real date written YYYY-MM-DD." };
    date = item.date;
  }

  let memberId: string | null = null;
  const email = text(item.person_email);
  if (email) {
    const m = lookup.members.find((x) => fold(x.email) === fold(email));
    if (!m) return { ok: false, error: `No person with the email "${email}" in this workspace.` };
    memberId = m.id;
  }

  const gid = text(item.asana_task_gid);
  if (gid && !isAsanaGid(gid)) return { ok: false, error: "asana_task_gid must be the digits of an Asana task id." };
  const externalId = text(item.external_id);
  if (externalId && externalId.length > 200) return { ok: false, error: "external_id must be at most 200 characters." };
  const note = typeof item.note === "string" ? item.note.trim() : "";
  if (note.length > 2000) return { ok: false, error: "note must be at most 2,000 characters." };
  const agent = text(item.agent_name);
  if (agent && agent.length > 200) return { ok: false, error: "agent_name must be at most 200 characters." };
  const provider = text(item.provider) ?? "";
  if (provider.length > 100) return { ok: false, error: "provider must be at most 100 characters." };

  return {
    ok: true,
    row: {
      project_id: project.id,
      task_id: taskId,
      entry_date: date,
      model,
      provider,
      input_tokens: input.n,
      output_tokens: output.n,
      cached_input_tokens: cached.n,
      requests: requests.n,
      member_id: memberId,
      agent_name: agent,
      note,
      asana_task_gid: gid,
      asana_task_name: gid ? (text(item.asana_task_name)?.slice(0, 1000) ?? null) : null,
      external_id: externalId,
    },
  };
}
