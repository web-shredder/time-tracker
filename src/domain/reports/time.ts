// The Time report: entries grouped by client, project, task or person, the detailed entry list,
// and its CSV export.

import type { EntryFilter, ProjectType } from "./filter";
import { amountCents, centsFromCentMinutes, int, intOrNull } from "./numbers";

export type TimeGroupBy = "client" | "project" | "task" | "task_group" | "person";
export const TIME_GROUP_BYS: TimeGroupBy[] = ["client", "project", "task", "task_group", "person"];

export type TimeSort = "date" | "person" | "client" | "project" | "task" | "minutes";
export const TIME_SORTS: TimeSort[] = ["date", "person", "client", "project", "task", "minutes"];

/** A row of public.report_time_groups, as PostgREST returns it. */
export type TimeGroupSql = {
  key1: string;
  label1: string;
  key2: string | null;
  label2: string | null;
  minutes: number;
  billable_minutes: number;
  billable_cent_minutes: number | null;
};

export type TimeFigures = {
  minutes: number;
  billableMinutes: number;
  /** round(sum of minutes x billable rate / 60). null for a member. */
  billableAmountCents: number | null;
  /** The entries behind minutes and the amount. */
  filter: EntryFilter;
  /** The entries behind billableMinutes. */
  billableFilter: EntryFilter;
};

export type TimeGroup = TimeFigures & {
  by: TimeGroupBy;
  key: string;
  label: string;
  /** The second level, empty when the report has one level. */
  children: TimeGroup[];
};

export type TimeGroups = { groupBy: TimeGroupBy; thenBy: TimeGroupBy | null; groups: TimeGroup[]; totals: TimeFigures };

const DIMENSION: Record<TimeGroupBy, "clientIds" | "projectIds" | "taskIds" | "taskGroupIds" | "memberIds"> = {
  client: "clientIds",
  project: "projectIds",
  task: "taskIds",
  task_group: "taskGroupIds",
  person: "memberIds",
};

/** The level report_time_groups groups by: a task group is read by task and merged in TS. */
export function sqlGroupBy(by: TimeGroupBy): Exclude<TimeGroupBy, "task_group"> {
  return by === "task_group" ? "task" : by;
}

export type TaskGroupRef = { id: string; name: string; sortOrder: number };

/** The key of tasks that have no group. Its filter matches nothing, so it has no entry link. */
export const NO_TASK_GROUP = "00000000-0000-0000-0000-000000000000";

/**
 * Rows of report_time_groups read by task, merged into task groups at one level (1 or 2). Sums
 * minutes, billable minutes and cent-minutes (null when any merged row has null). With level 1 the
 * rows come back in group order, then in the SQL order of their second level; with level 2 each
 * first-level key keeps its place and its groups follow group order.
 */
export function mergeTaskGroupRows(rows: TimeGroupSql[], level: 1 | 2, groupOf: Map<string, TaskGroupRef>): TimeGroupSql[] {
  const none: TaskGroupRef = { id: NO_TASK_GROUP, name: "No task group", sortOrder: Number.MAX_SAFE_INTEGER };
  const merged = new Map<string, { row: TimeGroupSql; order: number; first: number }>();
  rows.forEach((r, i) => {
    const taskId = level === 1 ? r.key1 : r.key2;
    if (taskId === null) return;
    const g = groupOf.get(taskId) ?? none;
    const next: TimeGroupSql =
      level === 1 ? { ...r, key1: g.id, label1: g.name } : { ...r, key2: g.id, label2: g.name };
    const key = `${next.key1}|${next.key2 ?? ""}`;
    const cur = merged.get(key);
    if (!cur) {
      merged.set(key, { row: { ...next, minutes: int(r.minutes), billable_minutes: int(r.billable_minutes) }, order: g.sortOrder, first: i });
      return;
    }
    cur.row.minutes = int(cur.row.minutes) + int(r.minutes);
    cur.row.billable_minutes = int(cur.row.billable_minutes) + int(r.billable_minutes);
    const a = intOrNull(cur.row.billable_cent_minutes);
    const b = intOrNull(r.billable_cent_minutes);
    cur.row.billable_cent_minutes = a === null || b === null ? null : a + b;
  });
  const list = [...merged.values()];
  if (level === 1) list.sort((a, b) => a.order - b.order || a.row.label1.localeCompare(b.row.label1) || a.first - b.first);
  else {
    const firstOfKey1 = new Map<string, number>();
    for (const x of list) if (!firstOfKey1.has(x.row.key1)) firstOfKey1.set(x.row.key1, x.first);
    list.sort((a, b) => firstOfKey1.get(a.row.key1)! - firstOfKey1.get(b.row.key1)! || a.order - b.order);
  }
  return list.map((x) => x.row);
}

/** The filter narrowed to one client, project, task or person. */
export function narrowFilter(filter: EntryFilter, by: TimeGroupBy, key: string): EntryFilter {
  return { ...filter, [DIMENSION[by]]: [key] };
}

type Acc = { minutes: number; billableMinutes: number; centMinutes: number | null };

function figures(acc: Acc, filter: EntryFilter): TimeFigures {
  return {
    minutes: acc.minutes,
    billableMinutes: acc.billableMinutes,
    billableAmountCents: acc.centMinutes === null ? null : centsFromCentMinutes(acc.centMinutes),
    filter,
    billableFilter: { ...filter, billable: true },
  };
}

function add(acc: Acc, row: TimeGroupSql) {
  acc.minutes += int(row.minutes);
  acc.billableMinutes += int(row.billable_minutes);
  const cm = intOrNull(row.billable_cent_minutes);
  acc.centMinutes = acc.centMinutes === null || cm === null ? null : acc.centMinutes + cm;
}

/**
 * Nests the rows of report_time_groups under their first-level key, keeping the SQL order.
 * First-level and total amounts are summed in cent-minutes and rounded once.
 */
export function buildTimeGroups(
  rows: TimeGroupSql[],
  base: EntryFilter,
  groupBy: TimeGroupBy,
  thenBy: TimeGroupBy | null,
  moneyVisible: boolean,
): TimeGroups {
  const empty = (): Acc => ({ minutes: 0, billableMinutes: 0, centMinutes: moneyVisible ? 0 : null });
  const total = empty();
  const top = new Map<string, { label: string; acc: Acc; children: TimeGroup[] }>();
  for (const row of rows) {
    add(total, row);
    let g = top.get(row.key1);
    if (!g) {
      g = { label: row.label1, acc: empty(), children: [] };
      top.set(row.key1, g);
    }
    add(g.acc, row);
    if (thenBy && row.key2 !== null) {
      const acc = empty();
      add(acc, row);
      const filter = narrowFilter(narrowFilter(base, groupBy, row.key1), thenBy, row.key2);
      g.children.push({ ...figures(acc, filter), by: thenBy, key: row.key2, label: row.label2 ?? "", children: [] });
    }
  }
  const groups = [...top.entries()].map(([key, g]) => ({
    ...figures(g.acc, narrowFilter(base, groupBy, key)),
    by: groupBy,
    key,
    label: g.label,
    children: g.children,
  }));
  return { groupBy, thenBy, groups, totals: figures(total, base) };
}

/** A row of public.report_time_entries, as PostgREST returns it. */
export type TimeEntrySql = {
  id: string;
  entry_date: string;
  member_id: string;
  member_name: string;
  client_id: string;
  client_name: string;
  project_id: string;
  project_name: string;
  project_type: ProjectType;
  task_id: string;
  task_name: string;
  note: string;
  minutes: number;
  billable: boolean;
  billable_rate_cents: number | null;
  total_count: number;
  total_minutes: number;
};

export type TimeEntryRow = {
  id: string;
  date: string;
  memberId: string;
  memberName: string;
  clientId: string;
  clientName: string;
  projectId: string;
  projectName: string;
  projectType: ProjectType;
  taskId: string;
  taskName: string;
  note: string;
  minutes: number;
  billable: boolean;
  /** The billable rate stored on the entry, in cents per hour. null for a member. */
  billableRateCents: number | null;
  /** round(minutes x billable rate / 60). null for a member. */
  billableAmountCents: number | null;
};

export function toTimeEntryRow(r: TimeEntrySql): TimeEntryRow {
  const rate = intOrNull(r.billable_rate_cents);
  const minutes = int(r.minutes);
  return {
    id: r.id,
    date: r.entry_date,
    memberId: r.member_id,
    memberName: r.member_name,
    clientId: r.client_id,
    clientName: r.client_name,
    projectId: r.project_id,
    projectName: r.project_name,
    projectType: r.project_type,
    taskId: r.task_id,
    taskName: r.task_name,
    note: r.note,
    minutes,
    billable: r.billable,
    billableRateCents: rate,
    billableAmountCents: rate === null ? null : amountCents(minutes, rate),
  };
}

// ---------------------------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------------------------

/**
 * One CSV field. A value that starts with =, +, -, @, a tab or a carriage return gets a leading
 * single quote, so a spreadsheet does not run it as a formula. A value with a comma, a double
 * quote, a line break or leading or trailing spaces is quoted, with inner quotes doubled.
 */
export function csvCell(value: string | number | boolean | null | undefined): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text) || /^\s|\s$/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function csvLine(cells: (string | number | boolean | null | undefined)[]): string {
  return cells.map(csvCell).join(",");
}

function decimal(value: number, per: number): string {
  return (value / per).toFixed(2);
}

/** The entry list as CSV with a header row, lines ending in CRLF. Money columns only when visible. */
export function timeEntriesCsv(rows: TimeEntryRow[], moneyVisible: boolean): string {
  const header = ["Date", "Client", "Project", "Task", "Person", "Notes", "Hours", "Minutes", "Billable"];
  if (moneyVisible) header.push("Billable rate", "Billable amount");
  const lines = [csvLine(header)];
  for (const r of rows) {
    const cells: (string | number)[] = [
      r.date,
      r.clientName,
      r.projectName,
      r.taskName,
      r.memberName,
      r.note,
      decimal(r.minutes, 60),
      r.minutes,
      r.billable ? "Yes" : "No",
    ];
    if (moneyVisible) {
      cells.push(
        r.billableRateCents === null ? "" : decimal(r.billableRateCents, 100),
        r.billableAmountCents === null ? "" : decimal(r.billableAmountCents, 100),
      );
    }
    lines.push(csvLine(cells));
  }
  return lines.join("\r\n") + "\r\n";
}
