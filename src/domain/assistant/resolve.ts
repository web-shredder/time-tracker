// Turns a write tool's input from the model into the exact changes the panel shows for Confirm,
// or into a question when a name, date or duration does not match exactly one thing. It never
// picks a project or task the person did not name: an unknown or ambiguous name becomes a
// question with the choices.

import { formatDuration, parseDuration } from "../duration";
import { weekOf } from "../week";
import { resolveDay } from "./dates";
import type {
  ProposeChangeInput,
  ProposeCopyInput,
  ProposeDeleteInput,
  ProposeEntriesInput,
  ProposeTimeOffInput,
  StartTimerInput,
} from "./schemas";

export type ResolveProject = {
  id: string;
  name: string;
  clientName: string;
  color: number;
  clientLogoUrl?: string | null;
  /** Project type; "time_off" marks time off projects. */
  type?: string;
  tasks: { id: string; name: string }[];
};

export type ExistingEntry = {
  id: string;
  memberId: string;
  projectId: string;
  taskId: string;
  entryDate: string;
  minutes: number;
  note: string;
  /** The Asana task stored on the entry, shown on the proposal card. */
  asana?: { gid: string; name: string } | null;
};

export type ResolveEnv = {
  /** The projects the person may log to, with their tasks. */
  projects: ResolveProject[];
  /** Names for projects and tasks the person can no longer log to. */
  labels?: {
    projects: Record<string, { name: string; clientName: string; color: number; clientLogoUrl?: string | null }>;
    tasks: Record<string, string>;
  };
  today: string;
  weekStartsOn: 0 | 1;
  notesRequired: boolean;
  /** Choices the person tapped earlier in this conversation, by Clarification.remember key. */
  remembered?: Record<string, string>;
};

/** One row of a proposal, with the names and logo the panel draws. */
/** The calendar event a new entry is logged from (calendar_suggestions, then propose_entries). */
export type CalendarLink = { calendarId: string; eventId: string; startsAt: string; endsAt: string };

export type DraftRow = {
  /** Set when the entry is logged from a calendar event: the confirm step links it to that event. */
  calendar?: CalendarLink;
  /** The Asana task the person named, attached when the entry is saved. */
  asana?: { gid: string; name: string };
  date: string;
  projectId: string;
  projectName: string;
  clientName: string;
  clientLogoUrl: string | null;
  color: number;
  taskId: string;
  taskName: string;
  minutes: number;
  note: string;
};

export type Proposal =
  | { kind: "create"; timeOff: boolean; rows: DraftRow[] }
  | { kind: "change"; entryId: string; before: DraftRow; after: DraftRow }
  | { kind: "delete"; entries: (DraftRow & { id: string })[] }
  | { kind: "copy"; span: "day" | "week"; fromDates: string[]; toDates: string[] };

/**
 * A question for the person. `options` are shown as choices they can tap; when `remember` is set,
 * the panel keeps the tapped choice under that key for the rest of the conversation.
 */
export type Clarification = { kind: "clarify"; question: string; options?: string[]; remember?: string };

export type Resolved<T> = { ok: true; value: T } | { ok: false; clarify: Clarification };

const ask = (question: string, options?: string[]): { ok: false; clarify: Clarification } => ({
  ok: false,
  clarify: { kind: "clarify", question, ...(options && options.length > 0 ? { options: options.slice(0, 12) } : {}) },
});

const norm = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const fullName = (p: { name: string; clientName: string }) => `${p.clientName} / ${p.name}`;

/** One project by id or by name, or a question listing the matches or the choices. */
export function resolveProject(query: string, projects: ResolveProject[]): Resolved<ResolveProject> {
  const byId = projects.find((p) => p.id === query.trim());
  if (byId) return { ok: true, value: byId };
  const q = norm(query);
  if (q === "") return ask("Which project?", projects.map(fullName));
  const exact = projects.filter((p) => norm(p.name) === q || norm(`${p.clientName} ${p.name}`) === q);
  if (exact.length === 1) return { ok: true, value: exact[0] };
  if (exact.length > 1) return ask(`More than one project is named "${query}". Which one?`, exact.map(fullName));
  const words = q.split(" ");
  const partial = projects.filter((p) => {
    const hay = norm(`${p.clientName} ${p.name}`);
    return words.every((w) => hay.split(" ").includes(w));
  });
  if (partial.length === 1) return { ok: true, value: partial[0] };
  if (partial.length > 1) return ask(`More than one project matches "${query}". Which one?`, partial.map(fullName));
  return ask(`No project you can log to is named "${query}". Which project?`, projects.map(fullName));
}

/** One of the project's tasks by id or name. A project with one task needs no name. */
export function resolveTask(query: string | undefined, project: ResolveProject): Resolved<{ id: string; name: string }> {
  const names = project.tasks.map((t) => t.name);
  if (project.tasks.length === 0) return ask(`${project.name} has no tasks to log to. Choose another project.`);
  if (query === undefined || query.trim() === "") {
    if (project.tasks.length === 1) return { ok: true, value: project.tasks[0] };
    return ask(`Which task on ${project.name}?`, names);
  }
  const byId = project.tasks.find((t) => t.id === query.trim());
  if (byId) return { ok: true, value: byId };
  const q = norm(query);
  const exact = project.tasks.filter((t) => norm(t.name) === q);
  if (exact.length === 1) return { ok: true, value: exact[0] };
  const partial = project.tasks.filter((t) => norm(t.name).includes(q));
  if (partial.length === 1) return { ok: true, value: partial[0] };
  return ask(`${project.name} has no task named "${query}". Which task?`, names);
}

/** Minutes from "1:30", "1.5", "2h", "45m", "45 minutes" or "2 hours". */
export function resolveMinutes(text: string): Resolved<number> {
  const cleaned = text
    .toLowerCase()
    .replace(/\b(hours?|hrs?)\b/g, "h")
    .replace(/\b(minutes?|mins?)\b/g, "m")
    .replace(/\s+(?=[hm]\b)/g, "")
    .trim();
  const parsed = parseDuration(cleaned);
  if (parsed.ok) return { ok: true, value: parsed.minutes };
  return ask(`"${text}" is not a duration from 0:01 to 24:00. How long?`);
}

export function resolveDate(text: string, env: ResolveEnv): Resolved<string> {
  const date = resolveDay(text, env.today, env.weekStartsOn);
  return date ? { ok: true, value: date } : ask(`Which date is "${text}"?`);
}

function row(
  project: Pick<ResolveProject, "id" | "name" | "clientName" | "color" | "clientLogoUrl">,
  task: { id: string; name: string },
  date: string,
  minutes: number,
  note: string,
): DraftRow {
  return {
    date,
    projectId: project.id,
    projectName: project.name,
    clientName: project.clientName,
    clientLogoUrl: project.clientLogoUrl ?? null,
    color: project.color,
    taskId: task.id,
    taskName: task.name,
    minutes,
    note,
  };
}

function checkNote(note: string, env: ResolveEnv): Clarification | null {
  return env.notesRequired && note.trim() === ""
    ? { kind: "clarify", question: "This workspace requires a note on each entry. What should the note say?" }
    : null;
}

/** New entries. */
export function resolveEntries(input: ProposeEntriesInput, env: ResolveEnv): Resolved<Proposal> {
  const rows: DraftRow[] = [];
  for (const e of input.entries) {
    const project = resolveProject(e.project, env.projects);
    if (!project.ok) return project;
    const task = resolveTask(e.task, project.value);
    if (!task.ok) return task;
    const date = resolveDate(e.date, env);
    if (!date.ok) return date;
    const minutes = resolveMinutes(e.duration);
    if (!minutes.ok) return minutes;
    // An empty note takes the Asana task's name, as on the Time screen; a typed note stays.
    const note = (e.note ?? "").trim() || (e.asana_task?.name.trim().slice(0, 2000) ?? "");
    const missing = checkNote(note, env);
    if (missing) return { ok: false, clarify: missing };
    const r = row(project.value, task.value, date.value, minutes.value, note);
    if (e.asana_task) r.asana = { gid: e.asana_task.gid, name: e.asana_task.name };
    const c = e.calendar_event;
    if (c) r.calendar = { calendarId: c.calendar_id, eventId: c.event_id, startsAt: c.starts_at, endsAt: c.ends_at };
    rows.push(r);
  }
  return { ok: true, value: { kind: "create", timeOff: false, rows } };
}

/** Time off: entries on the workspace's time off project. */
export function resolveTimeOff(input: ProposeTimeOffInput, env: ResolveEnv): Resolved<Proposal> {
  const timeOff = env.projects.filter((p) => p.type === "time_off");
  if (timeOff.length === 0) return ask("You cannot log to a time off project in this workspace. Ask an admin to assign you to one.");
  let project: ResolveProject;
  if (input.project) {
    const found = resolveProject(input.project, timeOff);
    if (!found.ok) return found;
    project = found.value;
  } else if (timeOff.length === 1) {
    project = timeOff[0];
  } else {
    return ask("Which time off project?", timeOff.map(fullName));
  }
  // A project with one task uses it; otherwise the task the person chose earlier in the
  // conversation, or a question with the tasks as choices, remembered once tapped.
  const rememberKey = `timeOffTask:${project.id}`;
  const remembered = env.remembered?.[rememberKey];
  const taskQuery = input.task ?? (remembered && project.tasks.some((t) => t.name === remembered) ? remembered : undefined);
  const task = resolveTask(taskQuery, project);
  if (!task.ok) {
    if (input.task === undefined && project.tasks.length > 1) {
      return { ok: false, clarify: { ...task.clarify, question: "Which time off task?", remember: rememberKey } };
    }
    return task;
  }
  const minutes = resolveMinutes(input.duration);
  if (!minutes.ok) return minutes;
  const note = (input.note ?? "").trim() || (env.notesRequired ? "Time off" : "");
  const rows: DraftRow[] = [];
  for (const d of input.dates) {
    const date = resolveDate(d, env);
    if (!date.ok) return date;
    rows.push(row(project, task.value, date.value, minutes.value, note));
  }
  return { ok: true, value: { kind: "create", timeOff: true, rows } };
}

function labelled(entry: ExistingEntry, env: ResolveEnv): DraftRow {
  const live = env.projects.find((p) => p.id === entry.projectId);
  const label = env.labels?.projects[entry.projectId];
  const project = live ?? {
    id: entry.projectId,
    name: label?.name ?? "Project",
    clientName: label?.clientName ?? "",
    color: label?.color ?? 5,
    clientLogoUrl: label?.clientLogoUrl ?? null,
  };
  const taskName = live?.tasks.find((t) => t.id === entry.taskId)?.name ?? env.labels?.tasks[entry.taskId] ?? "Task";
  const r = row(project, { id: entry.taskId, name: taskName }, entry.entryDate, entry.minutes, entry.note);
  return entry.asana ? { ...r, asana: { gid: entry.asana.gid, name: entry.asana.name } } : r;
}

/** A change to one entry. `entry` is the entry as the database returns it to the person. */
export function resolveChange(input: ProposeChangeInput, entry: ExistingEntry | null, env: ResolveEnv): Resolved<Proposal> {
  if (!entry) return ask("That entry was not found, or you cannot read it. Which entry?");
  const before = labelled(entry, env);
  let after = { ...before };
  if (input.project !== undefined) {
    const project = resolveProject(input.project, env.projects);
    if (!project.ok) return project;
    const task = resolveTask(input.task, project.value);
    if (!task.ok) return task;
    // The stored Asana task stays on the entry (a change does not send it), so the card keeps showing it.
    after = { ...row(project.value, task.value, after.date, after.minutes, after.note), ...(before.asana ? { asana: before.asana } : {}) };
  } else if (input.task !== undefined) {
    const project = env.projects.find((p) => p.id === entry.projectId);
    if (!project) return ask("You can no longer log to this entry's project. Which project should it move to?");
    const task = resolveTask(input.task, project);
    if (!task.ok) return task;
    after = { ...after, taskId: task.value.id, taskName: task.value.name };
  }
  if (input.date !== undefined) {
    const date = resolveDate(input.date, env);
    if (!date.ok) return date;
    after.date = date.value;
  }
  if (input.duration !== undefined) {
    const minutes = resolveMinutes(input.duration);
    if (!minutes.ok) return minutes;
    after.minutes = minutes.value;
  }
  if (input.note !== undefined) after.note = input.note.trim();
  const missing = checkNote(after.note, env);
  if (missing) return { ok: false, clarify: missing };
  const same =
    after.date === before.date &&
    after.projectId === before.projectId &&
    after.taskId === before.taskId &&
    after.minutes === before.minutes &&
    after.note === before.note;
  if (same) return ask("That change leaves the entry as it is. What should change?");
  return { ok: true, value: { kind: "change", entryId: entry.id, before, after } };
}

/** Deleting entries. Entries the person cannot read are a question, not a guess. */
export function resolveDelete(input: ProposeDeleteInput, found: (ExistingEntry | null)[], env: ResolveEnv): Resolved<Proposal> {
  const entries: (DraftRow & { id: string })[] = [];
  for (let i = 0; i < input.entryIds.length; i++) {
    const e = found[i];
    if (!e) return ask("One of those entries was not found, or you cannot read it. Which entry?");
    entries.push({ ...labelled(e, env), id: e.id });
  }
  return { ok: true, value: { kind: "delete", entries } };
}

/** Copying a day to a day, or a week to a week. */
export function resolveCopy(input: ProposeCopyInput, env: ResolveEnv): Resolved<Proposal> {
  const from = resolveDate(input.from, env);
  if (!from.ok) return from;
  const to = resolveDate(input.to, env);
  if (!to.ok) return to;
  const fromDates = input.span === "day" ? [from.value] : weekOf(from.value, env.weekStartsOn);
  const toDates = input.span === "day" ? [to.value] : weekOf(to.value, env.weekStartsOn);
  if (fromDates[0] === toDates[0]) return ask("The days to copy from and to are the same. Which days?");
  return { ok: true, value: { kind: "copy", span: input.span, fromDates, toDates } };
}

/** The project and task a timer starts on. */
export function resolveTimerStart(input: StartTimerInput, env: ResolveEnv): Resolved<{ project: ResolveProject; task: { id: string; name: string } }> {
  const project = resolveProject(input.project, env.projects);
  if (!project.ok) return project;
  const task = resolveTask(input.task, project.value);
  if (!task.ok) return task;
  return { ok: true, value: { project: project.value, task: task.value } };
}

/** A one-line description of a proposal for the model, such as "1 entry, 0:45 on Acme / Search retainer, 2026-11-30". */
export function describeRows(rows: DraftRow[]): string {
  const total = rows.reduce((s, r) => s + r.minutes, 0);
  const first = rows[0];
  const head = rows.length === 1 ? "1 entry" : `${rows.length} entries`;
  return first ? `${head}, ${formatDuration(total)} in total, first on ${first.date} to ${first.clientName} / ${first.projectName} (${first.taskName})` : head;
}
