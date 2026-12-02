// The forecast: expected hours per person and per client for the next weeks, from the open Asana
// tasks in linked Asana projects that have a due date.
//
// Hours of a task:
//   1. its estimate (the workspace's estimate field), when the task has one;
//   2. otherwise the median logged minutes of completed tasks in the same tracker project and
//      Asana section, when that section has at least MIN_SECTION_HISTORY completed tasks with time;
//   3. otherwise the median of completed tasks in the same tracker project (at least one);
//   4. otherwise 0, and the task is listed under "No estimate".
// 2 and 3 are marked "from history".
//
// Placement: a task with start_on and due_on is spread evenly over the working days (Monday to
// Friday, not a workspace holiday) from start_on to due_on; a task with a due date only is placed
// on its due date. Days before today move to today, so an overdue task counts in the current week.
// Only the days inside the horizon count. A task without a due date is not placed.
//
// People are matched to Asana assignees by email, without case.

import { addDays } from "../zoned";
import { isWeekday, monthEndOf, monthOf, weekdaysBetween, weekStartOf } from "../reports/dates";

export const FORECAST_WEEKS = 8;
export const MIN_SECTION_HISTORY = 5;

export type EstimateBasis = "estimate" | "history_section" | "history_project" | "none";

export type ForecastTask = {
  gid: string;
  name: string;
  permalinkUrl: string | null;
  /** The tracker project the Asana project is linked to. */
  projectId: string;
  projectName: string;
  projectType: string;
  clientId: string;
  clientName: string;
  sectionName: string | null;
  assigneeEmail: string | null;
  assigneeName: string | null;
  dueOn: string | null;
  startOn: string | null;
  estimateMinutes: number | null;
};

/** A completed task with time logged to it, for the medians. */
export type HistoryTask = { projectId: string; sectionName: string | null; loggedMinutes: number };

export type ForecastPersonInput = {
  memberId: string;
  name: string;
  email: string;
  /** Available minutes per week start (capacity minus time off and holidays); null when not visible. */
  availableByWeek: Record<string, number | null>;
};

export type ForecastRetainerInput = {
  projectId: string;
  projectName: string;
  clientId: string;
  clientName: string;
  /** Allotment minus hours used this month; null without monthly hours. */
  remainingMinutes: number | null;
};

/** A fixed-fee or hourly project's hours budget left to date (the Projects report). */
export type ForecastProjectInput = {
  projectId: string;
  projectName: string;
  clientId: string;
  clientName: string;
  /** Hours budget minus hours used to date; null without an hours budget. */
  remainingMinutes: number | null;
};

export type PlacedTask = ForecastTask & {
  minutes: number;
  basis: EstimateBasis;
  /** Minutes placed in each week of the horizon. */
  byWeek: Record<string, number>;
  /** Minutes placed in the current month from today on. */
  thisMonthMinutes: number;
  memberId: string | null;
};

export type WeekCell = { weekStart: string; expected: number; available: number | null; difference: number | null };

export type ForecastPersonRow = { memberId: string; name: string; email: string; weeks: WeekCell[]; expected: number };
export type ForecastClientRow = { clientId: string; clientName: string; weeks: { weekStart: string; expected: number }[]; expected: number };
export type ForecastRetainerRow = ForecastRetainerInput & { expected: number; difference: number | null };
/** expected: the project's placed hours in the whole horizon. */
export type ForecastProjectRow = ForecastProjectInput & { expected: number; difference: number | null };

export type Overload = { memberId: string; name: string; weekStart: string; expected: number; available: number; over: number };

export type Forecast = {
  today: string;
  weekStarts: string[];
  /** The last day counted. */
  horizonEnd: string;
  month: string;
  tasks: PlacedTask[];
  people: ForecastPersonRow[];
  /** Placed tasks with no assignee, or an assignee who is not a person in the workspace. */
  unassigned: { weeks: { weekStart: string; expected: number }[]; expected: number };
  clients: ForecastClientRow[];
  retainers: ForecastRetainerRow[];
  projects: ForecastProjectRow[];
  needs: {
    overloads: Overload[];
    retainersOver: ForecastRetainerRow[];
    /** Fixed-fee and hourly projects whose expected hours in the horizon pass their remaining budget. */
    projectsOver: ForecastProjectRow[];
    noAssignee: PlacedTask[];
    unknownAssignee: PlacedTask[];
    noDueDate: PlacedTask[];
    noEstimate: PlacedTask[];
  };
  totals: { expected: number; fromEstimate: number; fromHistory: number; placedTasks: number };
};

/** The median of a list of numbers; the mean of the middle two for an even count. */
export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const sectionKey = (projectId: string, section: string | null) => `${projectId}|${(section ?? "").trim().toLowerCase()}`;

/** The minutes of a task and where they came from. */
export function taskMinutes(task: Pick<ForecastTask, "projectId" | "sectionName" | "estimateMinutes">, history: HistoryTask[]): { minutes: number; basis: EstimateBasis } {
  if (task.estimateMinutes !== null && task.estimateMinutes !== undefined) return { minutes: task.estimateMinutes, basis: "estimate" };
  const logged = history.filter((h) => h.projectId === task.projectId && h.loggedMinutes > 0);
  const section = logged.filter((h) => sectionKey(h.projectId, h.sectionName) === sectionKey(task.projectId, task.sectionName));
  if (section.length >= MIN_SECTION_HISTORY) return { minutes: median(section.map((h) => h.loggedMinutes))!, basis: "history_section" };
  if (logged.length > 0) return { minutes: median(logged.map((h) => h.loggedMinutes))!, basis: "history_project" };
  return { minutes: 0, basis: "none" };
}

/** Working days from `from` to `to`, both included: weekdays that are not holidays. Callers bound the span. */
export function workingDays(from: string, to: string, holidays: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) if (isWeekday(d) && !holidays.has(d)) out.push(d);
  return out;
}

/** The number of working days from `from` to `to`, counted without a day-by-day loop. */
export function workingDayCount(from: string, to: string, holidays: ReadonlySet<string>): number {
  if (to < from) return 0;
  let n = weekdaysBetween(from, to);
  for (const h of holidays) if (h >= from && h <= to && isWeekday(h)) n--;
  return n;
}

export type Placement = {
  /** Working days the task's minutes are spread over (at least 1 when it has a due date). */
  dayCount: number;
  /** The days inside [windowFrom, windowTo] that receive a share. */
  days: string[];
};

/**
 * Where a task's minutes fall: the working days from its start (or its due date) to its due date,
 * moved to today when they are past; its due date (or today) alone when that span has no working
 * day. Only the days inside the window are listed, so a far-off start or due date costs nothing.
 */
export function placement(
  task: Pick<ForecastTask, "dueOn" | "startOn">,
  today: string,
  holidays: ReadonlySet<string>,
  windowTo: string,
): Placement {
  if (!task.dueOn) return { dayCount: 0, days: [] };
  const due = task.dueOn < today ? today : task.dueOn;
  let from = task.startOn && task.startOn <= task.dueOn ? task.startOn : task.dueOn;
  if (from < today) from = today;
  const count = workingDayCount(from, due, holidays);
  if (count === 0) return { dayCount: 1, days: due <= windowTo ? [due] : [] };
  const last = due < windowTo ? due : windowTo;
  return { dayCount: count, days: from <= last ? workingDays(from, last, holidays) : [] };
}

/** The placement days of a task within a window that ends at `windowTo` (default: a year after today). */
export function placementDays(task: Pick<ForecastTask, "dueOn" | "startOn">, today: string, holidays: ReadonlySet<string>, windowTo = addDays(today, 366)): string[] {
  return placement(task, today, holidays, windowTo).days;
}

export function buildForecast(input: {
  today: string;
  weekStartsOn: 0 | 1;
  weeks?: number;
  holidays: Iterable<string>;
  tasks: ForecastTask[];
  history: HistoryTask[];
  people: ForecastPersonInput[];
  retainers: ForecastRetainerInput[];
  projects?: ForecastProjectInput[];
}): Forecast {
  const weeks = input.weeks ?? FORECAST_WEEKS;
  const holidays = new Set(input.holidays);
  const first = weekStartOf(input.today, input.weekStartsOn);
  const weekStarts = Array.from({ length: weeks }, (_, i) => addDays(first, i * 7));
  const horizonEnd = addDays(first, weeks * 7 - 1);
  const month = monthOf(input.today);
  const monthEnd = monthEndOf(month);
  const byEmail = new Map(input.people.map((p) => [p.email.toLowerCase(), p]));

  const placed: PlacedTask[] = input.tasks.map((t) => {
    const { minutes, basis } = taskMinutes(t, input.history);
    const { dayCount, days } = placement(t, input.today, holidays, monthEnd > horizonEnd ? monthEnd : horizonEnd);
    const share = dayCount ? minutes / dayCount : 0;
    const byWeek: Record<string, number> = {};
    let thisMonth = 0;
    for (const d of days) {
      if (d <= horizonEnd) {
        const w = weekStartOf(d, input.weekStartsOn);
        byWeek[w] = (byWeek[w] ?? 0) + share;
      }
      if (d <= monthEnd) thisMonth += share;
    }
    const person = t.assigneeEmail ? byEmail.get(t.assigneeEmail.toLowerCase()) : undefined;
    return { ...t, minutes, basis, byWeek, thisMonthMinutes: thisMonth, memberId: person?.memberId ?? null };
  });

  const people: ForecastPersonRow[] = input.people.map((p) => {
    const mine = placed.filter((t) => t.memberId === p.memberId);
    const cells = weekStarts.map((w) => {
      const expected = mine.reduce((s, t) => s + (t.byWeek[w] ?? 0), 0);
      const available = p.availableByWeek[w] ?? null;
      return { weekStart: w, expected, available, difference: available === null ? null : available - expected };
    });
    return { memberId: p.memberId, name: p.name, email: p.email, weeks: cells, expected: cells.reduce((s, c) => s + c.expected, 0) };
  });

  const noPerson = placed.filter((t) => t.memberId === null);
  const unassignedWeeks = weekStarts.map((w) => ({ weekStart: w, expected: noPerson.reduce((s, t) => s + (t.byWeek[w] ?? 0), 0) }));

  const clientMap = new Map<string, ForecastClientRow>();
  for (const t of placed) {
    let row = clientMap.get(t.clientId);
    if (!row) {
      row = { clientId: t.clientId, clientName: t.clientName, weeks: weekStarts.map((w) => ({ weekStart: w, expected: 0 })), expected: 0 };
      clientMap.set(t.clientId, row);
    }
    for (const cell of row.weeks) cell.expected += t.byWeek[cell.weekStart] ?? 0;
  }
  const clients = [...clientMap.values()]
    .map((c) => ({ ...c, expected: c.weeks.reduce((s, w) => s + w.expected, 0) }))
    .filter((c) => c.expected > 0)
    .sort((a, b) => b.expected - a.expected || a.clientName.localeCompare(b.clientName));

  const retainers: ForecastRetainerRow[] = input.retainers
    .map((r) => {
      const expected = placed.filter((t) => t.projectId === r.projectId).reduce((s, t) => s + t.thisMonthMinutes, 0);
      return { ...r, expected, difference: r.remainingMinutes === null ? null : r.remainingMinutes - expected };
    })
    .filter((r) => r.expected > 0)
    .sort((a, b) => (a.difference ?? Infinity) - (b.difference ?? Infinity));

  // Fixed-fee and hourly projects: the expected hours in the horizon against the budget left today.
  const projects: ForecastProjectRow[] = (input.projects ?? [])
    .map((r) => {
      const expected = placed.filter((t) => t.projectId === r.projectId).reduce((s, t) => s + sumWeeks(t), 0);
      return { ...r, expected, difference: r.remainingMinutes === null ? null : r.remainingMinutes - expected };
    })
    .filter((r) => r.expected > 0)
    .sort((a, b) => (a.difference ?? Infinity) - (b.difference ?? Infinity));

  const overloads: Overload[] = [];
  for (const p of people) {
    for (const c of p.weeks) {
      if (c.available !== null && c.expected > c.available) {
        overloads.push({ memberId: p.memberId, name: p.name, weekStart: c.weekStart, expected: c.expected, available: c.available, over: c.expected - c.available });
      }
    }
  }
  overloads.sort((a, b) => a.weekStart.localeCompare(b.weekStart) || b.over - a.over);

  const inHorizon = placed.filter((t) => t.dueOn && Object.keys(t.byWeek).length > 0);
  const fromEstimate = inHorizon.reduce((s, t) => s + (t.basis === "estimate" ? sumWeeks(t) : 0), 0);
  const fromHistory = inHorizon.reduce((s, t) => s + (t.basis === "history_section" || t.basis === "history_project" ? sumWeeks(t) : 0), 0);

  return {
    today: input.today,
    weekStarts,
    horizonEnd,
    month,
    tasks: placed,
    people,
    unassigned: { weeks: unassignedWeeks, expected: unassignedWeeks.reduce((s, w) => s + w.expected, 0) },
    clients,
    retainers,
    projects,
    needs: {
      overloads,
      retainersOver: retainers.filter((r) => r.difference !== null && r.difference < 0),
      projectsOver: projects.filter((r) => r.difference !== null && r.difference < 0),
      noAssignee: placed.filter((t) => !t.assigneeEmail),
      unknownAssignee: placed.filter((t) => t.assigneeEmail && t.memberId === null),
      noDueDate: placed.filter((t) => !t.dueOn),
      noEstimate: placed.filter((t) => t.estimateMinutes === null),
    },
    totals: { expected: fromEstimate + fromHistory, fromEstimate, fromHistory, placedTasks: inHorizon.length },
  };
}

function sumWeeks(t: PlacedTask): number {
  return Object.values(t.byWeek).reduce((s, v) => s + v, 0);
}

/** A list of the tasks behind one forecast figure, from the screen's URL. */
export type ForecastListQuery =
  | { kind: "no-due" | "no-estimate" }
  | { kind: "no-assignee" | "unknown-assignee"; week?: string }
  | { kind: "person"; memberId: string; week?: string }
  | { kind: "unassigned"; week?: string }
  | { kind: "client"; clientId: string; week?: string }
  | { kind: "retainer"; projectId: string }
  | { kind: "project"; projectId: string };

/** The tasks behind a figure, with the minutes each puts in it: in the week, in the horizon or this month. */
export function forecastTaskList(f: Forecast, q: ForecastListQuery): { task: PlacedTask; minutes: number }[] {
  const inWeek = (t: PlacedTask, week?: string) => (week ? (t.byWeek[week] ?? 0) : Object.values(t.byWeek).reduce((a, b) => a + b, 0));
  let rows: { task: PlacedTask; minutes: number }[];
  switch (q.kind) {
    case "no-assignee":
      rows = f.needs.noAssignee.map((t) => ({ task: t, minutes: inWeek(t, q.week) })).filter((r) => !q.week || r.minutes > 0);
      break;
    case "unknown-assignee":
      rows = f.needs.unknownAssignee.map((t) => ({ task: t, minutes: inWeek(t, q.week) })).filter((r) => !q.week || r.minutes > 0);
      break;
    case "no-due":
      rows = f.needs.noDueDate.map((t) => ({ task: t, minutes: t.minutes }));
      break;
    case "no-estimate":
      rows = f.needs.noEstimate.map((t) => ({ task: t, minutes: inWeek(t) }));
      break;
    case "person":
      rows = f.tasks.filter((t) => t.memberId === q.memberId).map((t) => ({ task: t, minutes: inWeek(t, q.week) })).filter((r) => r.minutes > 0);
      break;
    case "unassigned":
      rows = f.tasks.filter((t) => t.memberId === null).map((t) => ({ task: t, minutes: inWeek(t, q.week) })).filter((r) => r.minutes > 0);
      break;
    case "client":
      rows = f.tasks.filter((t) => t.clientId === q.clientId).map((t) => ({ task: t, minutes: inWeek(t, q.week) })).filter((r) => r.minutes > 0);
      break;
    case "retainer":
      rows = f.tasks.filter((t) => t.projectId === q.projectId).map((t) => ({ task: t, minutes: t.thisMonthMinutes })).filter((r) => r.minutes > 0);
      break;
    case "project":
      rows = f.tasks.filter((t) => t.projectId === q.projectId).map((t) => ({ task: t, minutes: inWeek(t) })).filter((r) => r.minutes > 0);
      break;
  }
  return rows.sort((a, b) => (a.task.dueOn ?? "9999").localeCompare(b.task.dueOn ?? "9999") || b.minutes - a.minutes || a.task.name.localeCompare(b.task.name));
}
