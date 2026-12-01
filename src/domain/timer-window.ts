// The timer window: the small window a person pops out of the tab to start, stop and change the
// timer while working in other windows. Pure parts: the recent project and task pairs it offers as
// one-tap starts, the window's views and the size each view asks for.

export type Pair = { projectId: string; taskId: string };

/** A project the person may log to, with the ids of its tasks. */
export type LoggableProject = { id: string; tasks: { id: string }[] };

/**
 * The person's last `limit` distinct project and task pairs, newest first, from their entries
 * (newest first). A pair is offered only while the person may still log to the project and the
 * project still lists the task. `exclude` (the running timer) is left out.
 */
export function recentPairs(
  entries: readonly Pair[],
  projects: readonly LoggableProject[],
  limit = 3,
  exclude?: Pair | null,
): Pair[] {
  const loggable = new Map(projects.map((p) => [p.id, new Set(p.tasks.map((t) => t.id))]));
  const seen = new Set<string>();
  const out: Pair[] = [];
  for (const e of entries) {
    if (out.length >= limit) break;
    const key = `${e.projectId}:${e.taskId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (exclude && exclude.projectId === e.projectId && exclude.taskId === e.taskId) continue;
    if (!loggable.get(e.projectId)?.has(e.taskId)) continue;
    out.push({ projectId: e.projectId, taskId: e.taskId });
  }
  return out;
}

/** Puts a pair first and keeps the list distinct and at most `limit` long. */
export function pushPair(pairs: readonly Pair[], pair: Pair, limit = 3): Pair[] {
  const rest = pairs.filter((p) => p.projectId !== pair.projectId || p.taskId !== pair.taskId);
  return [pair, ...rest].slice(0, limit);
}

/** The entry a stop wrote, with the timer it came from, so Undo can restore it. */
export type StoppedRun = {
  entryId: string;
  projectId: string;
  taskId: string;
  note: string;
  minutes: number;
  /** The timer's start, ISO. */
  startedAt: string;
  /** The entry's date and start minute in the workspace zone, and its person, for Edit. */
  entryDate: string;
  start: number | null;
  memberId: string;
};

export type WindowView =
  /** The running time, or the recent pairs while idle. */
  | { kind: "compact" }
  /** Project, task and note for the running timer, or for a new timer while idle. */
  | { kind: "form" }
  /** The workspace requires a note and the timer has none: the note field, then stop. */
  | { kind: "note" }
  /** The entry just written by a stop, with Edit and Undo, for a few seconds. */
  | { kind: "stopped"; run: StoppedRun }
  /** Project, task, note and duration of the entry just written. */
  | { kind: "entry"; run: StoppedRun };

export type WindowEvent =
  | { type: "edit" }
  | { type: "new" }
  | { type: "collapse" }
  | { type: "needsNote" }
  | { type: "stopped"; run: StoppedRun }
  | { type: "editEntry" }
  | { type: "entrySaved"; run: StoppedRun }
  | { type: "undone" }
  | { type: "expire" }
  | { type: "started" }
  | { type: "timerGone" };

/** The next view. Events that do not apply to the current view leave it as it is. */
export function nextView(view: WindowView, event: WindowEvent): WindowView {
  switch (event.type) {
    case "edit":
    case "new":
      return view.kind === "compact" ? { kind: "form" } : view;
    case "collapse":
      return view.kind === "entry" ? { kind: "stopped", run: view.run } : { kind: "compact" };
    case "needsNote":
      return { kind: "note" };
    case "stopped":
      return { kind: "stopped", run: event.run };
    case "editEntry":
      return view.kind === "stopped" ? { kind: "entry", run: view.run } : view;
    case "entrySaved":
      return { kind: "stopped", run: event.run };
    case "undone":
    case "started":
      return { kind: "compact" };
    case "expire":
      // The confirmation leaves on its own; an open entry form stays until the person closes it.
      return view.kind === "stopped" ? { kind: "compact" } : view;
    case "timerGone":
      // The timer stopped elsewhere: a form or note bound to it has nothing left to change.
      return view.kind === "note" || view.kind === "form" ? { kind: "compact" } : view;
  }
}

export type WindowSize = { width: number; height: number };

/** The window size each view asks for. The person may resize it; the layout holds from 280 to 480 wide. */
export function sizeFor(
  view: WindowView,
  opts: { running: boolean; pairs: number; notice: boolean; error?: boolean },
): WindowSize {
  const width = 340;
  // Heights follow the 4px grid in TimerWindow.module.css: 12 top, 24 header, 16 bottom. The
  // one-time notice in the standalone window adds a 28px row, and an error or info line 24.
  const extra = (opts.notice ? 28 : 0) + (opts.error ? 24 : 0);
  switch (view.kind) {
    case "compact":
      // Header 24, task 16, 12, readout 48.
      if (opts.running) return { width, height: 128 + extra };
      // Header, 8, then one 36px row per recent pair (at least one row for the empty line).
      return { width, height: 60 + 36 * Math.max(1, opts.pairs) + extra };
    case "form":
      return { width, height: 320 + extra };
    case "entry":
      return { width, height: 396 + extra };
    case "note":
      return { width, height: 176 + extra };
    case "stopped":
      return { width, height: 128 + extra };
  }
}

/** How long the stopped confirmation stays before the window returns to its idle view. */
export const STOPPED_MS = 8000;

/**
 * The window's running time, always hours, minutes and seconds ("0:04:05", "12:30:00"), so the
 * figure keeps its shape at the hour and never reads as the h:mm of the entry it becomes.
 */
export function windowClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
