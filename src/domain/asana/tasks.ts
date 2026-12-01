// Asana tasks as the tracker stores and shows them: reading a pasted task URL, turning an API task
// into a cache row, and ordering tasks in the picker. Pure functions; Asana text is data.

const GID = /^[0-9]{1,30}$/;

export function isAsanaGid(value: unknown): value is string {
  return typeof value === "string" && GID.test(value);
}

/**
 * The task gid in an Asana task URL, or null. Accepts the classic form
 * https://app.asana.com/0/<project>/<task> (with an optional /f), the newer form
 * https://app.asana.com/1/<workspace>/project/<project>/task/<task> and .../task/<task>, and
 * finds the URL anywhere in a longer text such as a note.
 */
export function taskGidFromUrl(text: string): string | null {
  if (typeof text !== "string") return null;
  const match = text.match(/https:\/\/app\.asana\.com\/[^\s<>"')]+/);
  if (!match) return null;
  let url: URL;
  try {
    url = new URL(match[0]);
  } catch {
    return null;
  }
  const parts = url.pathname.split("/").filter(Boolean);
  const taskAt = parts.indexOf("task");
  if (taskAt >= 0 && isAsanaGid(parts[taskAt + 1])) return parts[taskAt + 1];
  if (parts[0] === "0" && parts.length >= 3) {
    const candidate = parts[2];
    if (isAsanaGid(candidate)) return candidate;
  }
  return null;
}

/** Removes the first Asana URL from a note, so a pasted link does not stay as the note's text. */
export function stripTaskUrl(text: string): string {
  return text.replace(/https:\/\/app\.asana\.com\/[^\s<>"')]+/, "").replace(/\s{2,}/g, " ").trim();
}

/** The fields the tracker reads from GET /tasks (opt_fields). */
export const TASK_OPT_FIELDS = [
  "name",
  "assignee.email",
  "assignee.name",
  "due_on",
  "start_on",
  "completed",
  "completed_at",
  "modified_at",
  "permalink_url",
  "custom_fields.gid",
  "custom_fields.number_value",
  "memberships.project.gid",
  "memberships.section.gid",
  "memberships.section.name",
].join(",");

/** A task as GET /tasks returns it with TASK_OPT_FIELDS. Every field may be missing. */
export type ApiTask = {
  gid: string;
  name?: string | null;
  assignee?: { gid?: string; email?: string | null; name?: string | null } | null;
  due_on?: string | null;
  start_on?: string | null;
  completed?: boolean | null;
  completed_at?: string | null;
  modified_at?: string | null;
  permalink_url?: string | null;
  custom_fields?: { gid?: string; number_value?: number | null }[] | null;
  memberships?: { project?: { gid?: string } | null; section?: { gid?: string; name?: string | null } | null }[] | null;
};

export type CachedTask = {
  asanaProjectGid: string;
  asanaTaskGid: string;
  name: string;
  assigneeGid: string | null;
  assigneeEmail: string | null;
  assigneeName: string | null;
  dueOn: string | null;
  startOn: string | null;
  completed: boolean;
  completedAt: string | null;
  estimateMinutes: number | null;
  sectionGid: string | null;
  sectionName: string | null;
  permalinkUrl: string | null;
  modifiedAt: string | null;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A task date the tracker keeps: a real date from 2000 to five years after `now`; anything else is null. */
export function saneTaskDate(value: unknown, now: Date = new Date()): string | null {
  if (typeof value !== "string" || !DATE.test(value)) return null;
  const t = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== value) return null;
  const max = `${now.getUTCFullYear() + 5}${now.toISOString().slice(4, 10)}`;
  return value >= "2000-01-01" && value <= max ? value : null;
}
const clip = (s: unknown, n: number): string | null => (typeof s === "string" && s.trim() ? s.trim().slice(0, n) : null);

export type EstimateField = { gid: string; unit: "hours" | "minutes" } | null;

/** One API task as a cache row for one Asana project, or null when the task is unusable. */
export function toCachedTask(task: ApiTask, projectGid: string, estimate: EstimateField, now: Date = new Date()): CachedTask | null {
  if (!task || !isAsanaGid(task.gid)) return null;
  const membership = (task.memberships ?? []).find((m) => m?.project?.gid === projectGid);
  let estimateMinutes: number | null = null;
  if (estimate) {
    const field = (task.custom_fields ?? []).find((f) => f?.gid === estimate.gid);
    const value = field?.number_value;
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      estimateMinutes = Math.round(estimate.unit === "hours" ? value * 60 : value);
      if (estimateMinutes > 1_000_000) estimateMinutes = null;
    }
  }
  const permalink = typeof task.permalink_url === "string" && task.permalink_url.startsWith("https://app.asana.com/") ? task.permalink_url.slice(0, 500) : null;
  return {
    asanaProjectGid: projectGid,
    asanaTaskGid: task.gid,
    name: clip(task.name, 1000) ?? "Untitled task",
    assigneeGid: isAsanaGid(task.assignee?.gid) ? task.assignee!.gid! : null,
    assigneeEmail: clip(task.assignee?.email, 320)?.toLowerCase() ?? null,
    assigneeName: clip(task.assignee?.name, 300),
    dueOn: saneTaskDate(task.due_on, now),
    startOn: saneTaskDate(task.start_on, now),
    completed: task.completed === true,
    completedAt: typeof task.completed_at === "string" ? task.completed_at : null,
    estimateMinutes,
    sectionGid: isAsanaGid(membership?.section?.gid) ? membership!.section!.gid! : null,
    sectionName: clip(membership?.section?.name, 500),
    permalinkUrl: permalink,
    modifiedAt: typeof task.modified_at === "string" ? task.modified_at : null,
  };
}

/** A task in the entry dialog's picker. */
export type PickerAsanaTask = {
  gid: string;
  name: string;
  sectionName: string | null;
  dueOn: string | null;
  assigneeEmail: string | null;
  completed: boolean;
  permalinkUrl: string | null;
};

/**
 * Picker order: open tasks first; among them the person's own tasks (assignee email), then the
 * rest; each group by due date (dated first, soonest first), then name. Completed tasks last.
 */
export function sortPickerTasks<T extends PickerAsanaTask>(tasks: T[], myEmail: string | null): T[] {
  const me = myEmail?.toLowerCase() ?? null;
  const rank = (t: T) => (t.completed ? 2 : me && t.assigneeEmail?.toLowerCase() === me ? 0 : 1);
  return [...tasks].sort((a, b) => {
    const r = rank(a) - rank(b);
    if (r) return r;
    if (a.dueOn !== b.dueOn) {
      if (!a.dueOn) return 1;
      if (!b.dueOn) return -1;
      return a.dueOn < b.dueOn ? -1 : 1;
    }
    return a.name.localeCompare(b.name);
  });
}

/** The note an entry gets when a task is chosen: the task's name when the note is empty. A typed note stays. */
export function noteForTask(currentNote: string, taskName: string): string {
  return currentNote.trim() === "" ? taskName.slice(0, 2000) : currentNote;
}
