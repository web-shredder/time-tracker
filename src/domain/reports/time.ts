// The Time report: entries grouped by client, project, task or person, the detailed entry list,
// and its CSV export.

import { usesAsana, type EntryFilter, type ProjectType } from "./filter";
import { amountCents, centsFromCentMinutes, int, intOrNull } from "./numbers";

export type TimeGroupBy = "client" | "project" | "task" | "task_group" | "person" | "asana_task";
export const TIME_GROUP_BYS: TimeGroupBy[] = ["client", "project", "task", "task_group", "person", "asana_task"];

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

const DIMENSION: Record<TimeGroupBy, "clientIds" | "projectIds" | "taskIds" | "taskGroupIds" | "memberIds" | "asanaTaskGids"> = {
  client: "clientIds",
  project: "projectIds",
  task: "taskIds",
  task_group: "taskGroupIds",
  person: "memberIds",
  asana_task: "asanaTaskGids",
};

/** The key and label of the group of entries without an Asana task. */
export const NO_ASANA_TASK = "none";
export const NO_ASANA_TASK_LABEL = "No Asana task";

/**
 * The level report_time_groups groups by: a task group is read by task and merged in TS. Asana
 * tasks are not a column of the report functions, so a report grouped or filtered by them is
 * built from its entries (groupEntryRows) instead.
 */
export function sqlGroupBy(by: TimeGroupBy): Exclude<TimeGroupBy, "task_group" | "asana_task"> {
  return by === "task_group" || by === "asana_task" ? "task" : by;
}

/** True when the report must be built from its entries in TS: grouped or filtered by Asana task. */
export function needsEntryGrouping(filter: EntryFilter, groupBy: TimeGroupBy, thenBy: TimeGroupBy | null): boolean {
  return usesAsana(filter) || groupBy === "asana_task" || thenBy === "asana_task";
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

/** The filter narrowed to one client, project, task, person or Asana task. */
export function narrowFilter(filter: EntryFilter, by: TimeGroupBy, key: string): EntryFilter {
  if (by === "asana_task" && key === NO_ASANA_TASK) {
    const { asanaTaskGids: _drop, ...rest } = filter;
    void _drop;
    return { ...rest, asana: "without" };
  }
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
  /** Read from time_entries by the server when the report needs them; absent otherwise. */
  asana_task_gid?: string | null;
  asana_task_name?: string | null;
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
  /** The Asana task stored on the entry, when the server read it. */
  asanaTaskGid?: string | null;
  asanaTaskName?: string | null;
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
    ...(r.asana_task_gid !== undefined ? { asanaTaskGid: r.asana_task_gid ?? null, asanaTaskName: r.asana_task_name ?? null } : {}),
  };
}

/** True when the entry passes the filter's Asana conditions. Other conditions are the SQL's. */
export function matchesAsana(row: Pick<TimeEntrySql, "asana_task_gid">, filter: EntryFilter): boolean {
  const gid = row.asana_task_gid ?? null;
  if (filter.asana === "with" && gid === null) return false;
  if (filter.asana === "without" && gid !== null) return false;
  if (filter.asanaTaskGids?.length && (gid === null || !filter.asanaTaskGids.includes(gid))) return false;
  return true;
}

function dimensionOf(row: TimeEntrySql, by: TimeGroupBy): { key: string; label: string } {
  switch (by) {
    case "client":
      return { key: row.client_id, label: row.client_name };
    case "project":
      return { key: row.project_id, label: row.project_name };
    case "task":
    case "task_group":
      return { key: row.task_id, label: row.task_name };
    case "person":
      return { key: row.member_id, label: row.member_name };
    case "asana_task":
      return row.asana_task_gid
        ? { key: row.asana_task_gid, label: row.asana_task_name || "Asana task" }
        : { key: NO_ASANA_TASK, label: NO_ASANA_TASK_LABEL };
  }
}

const lower = (s: string | null) => (s ?? "").toLowerCase();

/**
 * The rows report_time_groups would return, built from entries: summed by the first and second
 * level (a task group by task, merged afterwards by mergeTaskGroupRows), in the same order
 * (label, then key, at each level), with "No Asana task" last.
 */
export function groupEntryRows(rows: TimeEntrySql[], groupBy: TimeGroupBy, thenBy: TimeGroupBy | null): TimeGroupSql[] {
  const out = new Map<string, TimeGroupSql>();
  for (const r of rows) {
    const a = dimensionOf(r, groupBy);
    const b = thenBy ? dimensionOf(r, thenBy) : null;
    const key = `${a.key}|${b?.key ?? ""}`;
    let g = out.get(key);
    if (!g) {
      g = { key1: a.key, label1: a.label, key2: b?.key ?? null, label2: b?.label ?? null, minutes: 0, billable_minutes: 0, billable_cent_minutes: 0 };
      out.set(key, g);
    }
    const minutes = int(r.minutes);
    g.minutes += minutes;
    if (r.billable) g.billable_minutes += minutes;
    const rate = intOrNull(r.billable_rate_cents);
    g.billable_cent_minutes = g.billable_cent_minutes === null || rate === null ? null : g.billable_cent_minutes + minutes * rate;
  }
  const last = (k: string | null) => (k === NO_ASANA_TASK ? 1 : 0);
  return [...out.values()].sort(
    (x, y) =>
      last(x.key1) - last(y.key1) ||
      lower(x.label1).localeCompare(lower(y.label1)) ||
      x.key1.localeCompare(y.key1) ||
      last(x.key2) - last(y.key2) ||
      lower(x.label2).localeCompare(lower(y.label2)) ||
      (x.key2 ?? "").localeCompare(y.key2 ?? ""),
  );
}

/** Entries in the order report_time_entries returns them: the sort, then date (newest first). */
export function sortEntryRows<T extends TimeEntrySql>(rows: T[], sort: TimeSort, desc: boolean): T[] {
  const dir = desc ? -1 : 1;
  const value = (r: T): string | number => {
    switch (sort) {
      case "date":
        return r.entry_date;
      case "person":
        return lower(r.member_name);
      case "client":
        return lower(r.client_name);
      case "project":
        return lower(r.project_name);
      case "task":
        return lower(r.task_name);
      case "minutes":
        return int(r.minutes);
    }
  };
  return [...rows].sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    const c = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb));
    return c * dir || b.entry_date.localeCompare(a.entry_date) || a.id.localeCompare(b.id);
  });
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
/**
 * The entries as CSV. "Task group" is the group of the entry's task (from taskGroupOf, by task id;
 * empty without one), "Asana task" the name of the Asana task stored on the entry.
 */
export function timeEntriesCsv(rows: TimeEntryRow[], moneyVisible: boolean, taskGroupOf: (taskId: string) => string | null | undefined = () => null): string {
  const header = ["Date", "Client", "Project", "Task", "Task group", "Person", "Notes", "Asana task", "Hours", "Minutes", "Billable"];
  if (moneyVisible) header.push("Billable rate", "Billable amount");
  const lines = [csvLine(header)];
  for (const r of rows) {
    const cells: (string | number)[] = [
      r.date,
      r.clientName,
      r.projectName,
      r.taskName,
      taskGroupOf(r.taskId) ?? "",
      r.memberName,
      r.note,
      r.asanaTaskGid ? (r.asanaTaskName ?? "") : "",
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

// ---------------------------------------------------------------------------------------------
// AI usage beside the hours (the "Include AI usage" switch). Usage entries are grouped the same
// ways as time entries, with requests and tokens in place of hours. Cost is the owner's only:
// public.usage_rows returns null cost to everyone else, and a null anywhere keeps the sum null.
// ---------------------------------------------------------------------------------------------

/** A row of public.usage_rows, as PostgREST returns it. */
export type UsageRowSql = {
  id: string;
  entry_date: string;
  project_id: string;
  project_name: string;
  project_type: ProjectType;
  client_id: string;
  client_name: string;
  task_id: string;
  task_name: string;
  member_id: string | null;
  member_name: string | null;
  model: string;
  input_tokens: number | string;
  output_tokens: number | string;
  cached_input_tokens: number | string;
  requests: number;
  billable: boolean;
  asana_task_gid: string | null;
  asana_task_name: string | null;
  cost_cents: number | string | null;
};

/** The query keys of the AI usage list (/w/<slug>/time/usage) behind a usage figure. */
export type UsageLink = Record<string, string>;

export type UsageFigures = {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  /** Cents with four decimals summed, rounded once; null for everyone but an owner. */
  costCents: number | null;
  link: UsageLink;
};

export type UsageGroup = UsageFigures & { by: TimeGroupBy; key: string; label: string; children: UsageGroup[] };

export type UsageGroups = { groups: UsageGroup[]; totals: UsageFigures };

/** The key and label of usage entries without a person. */
export const NO_PERSON = "none";

/** True when a usage entry passes the report's filter (groups already expanded to ids). */
export function usageMatches(row: UsageRowSql, filter: EntryFilter): boolean {
  if (row.entry_date < filter.from || row.entry_date > filter.to) return false;
  if (filter.clientIds?.length && !filter.clientIds.includes(row.client_id)) return false;
  if (filter.projectIds?.length && !filter.projectIds.includes(row.project_id)) return false;
  if (filter.taskIds?.length && !filter.taskIds.includes(row.task_id)) return false;
  if (filter.memberIds?.length && (row.member_id === null || !filter.memberIds.includes(row.member_id))) return false;
  if (filter.billable !== undefined && row.billable !== filter.billable) return false;
  if (filter.projectTypes?.length && !filter.projectTypes.includes(row.project_type)) return false;
  return matchesAsana(row, filter);
}

function usageDimension(row: UsageRowSql, by: TimeGroupBy, groupOf: Map<string, TaskGroupRef>): { key: string; label: string; link: UsageLink } {
  switch (by) {
    case "client":
      return { key: row.client_id, label: row.client_name, link: { client: row.client_id } };
    case "project":
      return { key: row.project_id, label: row.project_name, link: { project: row.project_id } };
    case "task":
      return { key: row.task_id, label: row.task_name, link: { task: row.task_id } };
    case "task_group": {
      const g = groupOf.get(row.task_id);
      return g ? { key: g.id, label: g.name, link: { taskgroup: g.id } } : { key: NO_TASK_GROUP, label: "No task group", link: {} };
    }
    case "person":
      return row.member_id
        ? { key: row.member_id, label: row.member_name ?? "", link: { person: row.member_id } }
        : { key: NO_PERSON, label: "No person", link: {} };
    case "asana_task":
      return row.asana_task_gid
        ? { key: row.asana_task_gid, label: row.asana_task_name || "Asana task", link: { asanatask: row.asana_task_gid } }
        : { key: NO_ASANA_TASK, label: NO_ASANA_TASK_LABEL, link: { asana: "without" } };
  }
}

type UsageAcc = { requests: number; input: number; output: number; cached: number; cost: number | null };

function usageAdd(acc: UsageAcc, r: UsageRowSql) {
  acc.requests += int(r.requests);
  acc.input += Number(r.input_tokens) || 0;
  acc.output += Number(r.output_tokens) || 0;
  acc.cached += Number(r.cached_input_tokens) || 0;
  acc.cost = acc.cost === null || r.cost_cents === null ? null : acc.cost + Number(r.cost_cents);
}

function usageFigures(acc: UsageAcc, link: UsageLink): UsageFigures {
  return {
    requests: acc.requests,
    inputTokens: acc.input,
    outputTokens: acc.output,
    cachedInputTokens: acc.cached,
    costCents: acc.cost === null ? null : Math.round(acc.cost),
    link,
  };
}

/** The base link of the report's filter: its range, and its client, project, task and person when one is chosen. */
export function usageBaseLink(filter: EntryFilter): UsageLink {
  const link: UsageLink = { from: filter.from, to: filter.to };
  if (filter.clientIds?.length === 1) link.client = filter.clientIds[0];
  if (filter.projectIds?.length === 1) link.project = filter.projectIds[0];
  if (filter.taskIds?.length === 1) link.task = filter.taskIds[0];
  if (filter.memberIds?.length === 1) link.person = filter.memberIds[0];
  if (filter.asana) link.asana = filter.asana;
  if (filter.asanaTaskGids?.length === 1) link.asanatask = filter.asanaTaskGids[0];
  return link;
}

/**
 * Usage entries that pass the filter, grouped by one or two levels like the hours, most tokens
 * first at each level. costVisible is false for everyone but an owner: costs are then null.
 */
export function buildUsageGroups(
  rows: UsageRowSql[],
  filter: EntryFilter,
  groupBy: TimeGroupBy,
  thenBy: TimeGroupBy | null,
  costVisible: boolean,
  groupOf: Map<string, TaskGroupRef> = new Map(),
): UsageGroups {
  const empty = (): UsageAcc => ({ requests: 0, input: 0, output: 0, cached: 0, cost: costVisible ? 0 : null });
  const base = usageBaseLink(filter);
  const total = empty();
  const top = new Map<string, { label: string; link: UsageLink; acc: UsageAcc; children: Map<string, { label: string; link: UsageLink; acc: UsageAcc }> }>();
  for (const r of rows) {
    if (!usageMatches(r, filter)) continue;
    const row = costVisible ? r : { ...r, cost_cents: null };
    usageAdd(total, row);
    const a = usageDimension(row, groupBy, groupOf);
    let g = top.get(a.key);
    if (!g) {
      g = { label: a.label, link: { ...base, ...a.link }, acc: empty(), children: new Map() };
      top.set(a.key, g);
    }
    usageAdd(g.acc, row);
    if (thenBy) {
      const b = usageDimension(row, thenBy, groupOf);
      let c = g.children.get(b.key);
      if (!c) {
        c = { label: b.label, link: { ...g.link, ...b.link }, acc: empty() };
        g.children.set(b.key, c);
      }
      usageAdd(c.acc, row);
    }
  }
  const tokens = (x: UsageAcc) => x.input + x.output + x.cached;
  const order = <T extends { acc: UsageAcc; label: string }>(a: T, b: T) => tokens(b.acc) - tokens(a.acc) || a.label.localeCompare(b.label);
  const groups: UsageGroup[] = [...top.entries()]
    .sort(([, a], [, b]) => order(a, b))
    .map(([key, g]) => ({
      ...usageFigures(g.acc, g.link),
      by: groupBy,
      key,
      label: g.label,
      children: [...g.children.entries()]
        .sort(([, a], [, b]) => order(a, b))
        .map(([k, c]) => ({ ...usageFigures(c.acc, c.link), by: thenBy!, key: k, label: c.label, children: [] })),
    }));
  return { groups, totals: usageFigures(total, base) };
}
