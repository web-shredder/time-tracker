import "server-only";
import type { EntryFilter } from "@/domain/reports/filter";
import { expandGroups } from "@/domain/groups/filter";
import { usesAsana } from "@/domain/reports/filter";
import {
  buildTimeGroups,
  buildUsageGroups,
  groupEntryRows,
  matchesAsana,
  mergeTaskGroupRows,
  needsEntryGrouping,
  sortEntryRows,
  sqlGroupBy,
  TIME_GROUP_BYS,
  TIME_SORTS,
  timeEntriesCsv,
  toTimeEntryRow,
  type TimeEntryRow,
  type TimeEntrySql,
  type TimeGroupBy,
  type TimeGroups,
  type TimeGroupSql,
  type TimeSort,
  type UsageGroups,
  type UsageRowSql,
} from "@/domain/reports/time";
import { atLeast, type Result } from "../act";
import { groupLookup, loadGroups, type Groups } from "../group-data";
import { filterArgs, filterError, PAGE_ROWS, reportContext, rpcRows, type ReportCtx } from "./shared";

export type { EntryFilter, ProjectType } from "@/domain/reports/filter";
export type { TimeEntryRow, TimeFigures, TimeGroup, TimeGroupBy, TimeGroups, TimeSort, UsageGroup, UsageGroups } from "@/domain/reports/time";

/** The longest date range the Time report accepts, in days. */
export const TIME_MAX_DAYS = 731;
/** The most entries one CSV export holds. */
export const CSV_MAX_ROWS = 200_000;

export type TimePage = { sort?: TimeSort; desc?: boolean; limit?: number; offset?: number };

export type TimeEntriesPage = {
  rows: TimeEntryRow[];
  /** Entries that match the filter, before paging. */
  total: number;
  totalMinutes: number;
  sort: TimeSort;
  desc: boolean;
  limit: number;
  offset: number;
};

export type TimeReport = {
  filter: EntryFilter;
  /** True when billable amounts are shown (owner, admin, manager). */
  moneyVisible: boolean;
  groups: TimeGroups;
  entries: TimeEntriesPage;
  /** AI usage grouped the same ways, when "Include AI usage" is on; null otherwise. */
  usage: UsageGroups | null;
  /** True for an owner: usage cost is shown. */
  costVisible: boolean;
};

export type TimeReportQuery = TimePage & {
  filter: EntryFilter;
  groupBy: TimeGroupBy;
  thenBy?: TimeGroupBy | null;
  /** Adds the AI usage groups. */
  usage?: boolean;
};

/** The most entries a report grouped or filtered by Asana task reads. */
const ASANA_MAX_ENTRIES = 50_000;

const MAX_PAGE = 500;

function pageOf(page: TimePage): { sort: TimeSort; desc: boolean; limit: number; offset: number } | null {
  const sort = page.sort ?? "date";
  if (!TIME_SORTS.includes(sort)) return null;
  const limit = page.limit ?? 100;
  const offset = page.offset ?? 0;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE) return null;
  if (!Number.isInteger(offset) || offset < 0) return null;
  return { sort, desc: page.desc ?? true, limit, offset };
}

/** True when the filter names a team, project group or task group, which need the groups to expand. */
function hasGroups(filter: EntryFilter): boolean {
  return Boolean(filter.teamIds?.length || filter.projectGroupIds?.length || filter.taskGroupIds?.length);
}

/**
 * The filter with its groups turned into people, projects and tasks (expandGroups). The groups
 * are read with the caller's client; the report functions then apply row-level security to the
 * narrowed filter, so a group never reads more than the person may.
 */
async function expanded(ctx: ReportCtx, filter: EntryFilter, groups?: Groups): Promise<EntryFilter> {
  if (!hasGroups(filter)) return filter;
  return expandGroups(filter, groupLookup(groups ?? (await loadGroups(ctx.db, ctx.ws.id))));
}

/** The Asana task of each entry in the range that has one, read with the person's session. */
async function asanaOfEntries(ctx: ReportCtx, from: string, to: string, ids?: string[]): Promise<Map<string, { gid: string; name: string | null }>> {
  const out = new Map<string, { gid: string; name: string | null }>();
  for (;;) {
    let q = ctx.db
      .from("time_entries")
      .select("id, asana_task_gid, asana_task_name")
      .eq("workspace_id", ctx.ws.id)
      .gte("entry_date", from)
      .lte("entry_date", to)
      .not("asana_task_gid", "is", null);
    if (ids) q = q.in("id", ids);
    const { data, error } = await q.order("id").range(out.size, out.size + PAGE_ROWS - 1);
    if (error) throw new Error(`time_entries asana: ${error.message}`);
    for (const r of data ?? []) out.set(r.id as string, { gid: r.asana_task_gid as string, name: (r.asana_task_name as string | null) ?? null });
    if (!data || data.length < PAGE_ROWS || ids) return out;
  }
}

function withAsana(rows: TimeEntrySql[], map: Map<string, { gid: string; name: string | null }>): TimeEntrySql[] {
  return rows.map((r) => {
    const a = map.get(r.id);
    return { ...r, asana_task_gid: a?.gid ?? null, asana_task_name: a?.name ?? null };
  });
}

/**
 * Every entry that matches the filter, with its Asana task, for a report grouped or filtered by
 * Asana task (the report functions do not read those columns).
 */
async function allEntriesWithAsana(ctx: ReportCtx, filter: EntryFilter): Promise<TimeEntrySql[]> {
  const rows: TimeEntrySql[] = [];
  for (;;) {
    const { data, error } = await ctx.db.rpc("report_time_entries", {
      ...filterArgs(ctx.ws.id, filter),
      p_sort: "date",
      p_desc: true,
      p_limit: PAGE_ROWS,
      p_offset: rows.length,
    });
    if (error) throw new Error(`report_time_entries: ${error.message}`);
    const page = (data ?? []) as TimeEntrySql[];
    rows.push(...page);
    if (page.length < PAGE_ROWS) break;
    if (rows.length >= ASANA_MAX_ENTRIES) throw new TooManyEntries();
  }
  return withAsana(rows, await asanaOfEntries(ctx, filter.from, filter.to)).filter((r) => matchesAsana(r, filter));
}

class TooManyEntries extends Error {}

function pageFromRows(rows: TimeEntrySql[], page: NonNullable<ReturnType<typeof pageOf>>): TimeEntriesPage {
  const sorted = sortEntryRows(rows, page.sort, page.desc);
  return {
    rows: sorted.slice(page.offset, page.offset + page.limit).map(toTimeEntryRow),
    total: rows.length,
    totalMinutes: rows.reduce((s, r) => s + Number(r.minutes), 0),
    ...page,
  };
}

async function entriesPage(ctx: ReportCtx, filter: EntryFilter, page: NonNullable<ReturnType<typeof pageOf>>): Promise<TimeEntriesPage> {
  if (usesAsana(filter)) return pageFromRows(await allEntriesWithAsana(ctx, filter), page);
  const { data, error } = await ctx.db.rpc("report_time_entries", {
    ...filterArgs(ctx.ws.id, filter),
    p_sort: page.sort,
    p_desc: page.desc,
    p_limit: page.limit,
    p_offset: page.offset,
  });
  if (error) throw new Error(`report_time_entries: ${error.message}`);
  const plain = (data ?? []) as TimeEntrySql[];
  // The page's Asana tasks, for the mark beside each entry.
  const rows = plain.length ? withAsana(plain, await asanaOfEntries(ctx, filter.from, filter.to, plain.map((r) => r.id))) : plain;
  return {
    rows: rows.map(toTimeEntryRow),
    total: rows.length > 0 ? Number(rows[0].total_count) : 0,
    totalMinutes: rows.length > 0 ? Number(rows[0].total_minutes) : 0,
    ...page,
  };
}

/** The Time report: totals grouped by one or two levels, and the first page of entries. Every role. */
export async function loadTimeReport(slug: string, query: TimeReportQuery): Promise<Result<{ report: TimeReport }>> {
  const invalid = filterError(query?.filter, TIME_MAX_DAYS);
  if (invalid) return { ok: false, error: invalid };
  const thenBy = query.thenBy ?? null;
  if (!TIME_GROUP_BYS.includes(query.groupBy) || (thenBy !== null && (!TIME_GROUP_BYS.includes(thenBy) || thenBy === query.groupBy))) {
    return { ok: false, error: "Choose how to group the entries." };
  }
  const page = pageOf(query);
  if (!page) return { ok: false, error: "That page of entries is not valid. Reload the page." };
  const c = await reportContext(slug, "member");
  if (!c.ok) return c;
  const ctx = c.ctx;
  const moneyVisible = atLeast(ctx.role, "manager");
  try {
    const usesTaskGroups = query.groupBy === "task_group" || thenBy === "task_group";
    const groups = hasGroups(query.filter) || usesTaskGroups ? await loadGroups(ctx.db, ctx.ws.id) : undefined;
    const sqlFilter = await expanded(ctx, query.filter, groups);
    let sqlRows: TimeGroupSql[];
    let entries: TimeEntriesPage;
    if (needsEntryGrouping(sqlFilter, query.groupBy, thenBy)) {
      // Asana tasks are not columns of the report functions: group the entries here.
      const all = await allEntriesWithAsana(ctx, sqlFilter);
      sqlRows = groupEntryRows(all, query.groupBy, thenBy);
      entries = pageFromRows(all, page);
    } else {
      [sqlRows, entries] = await Promise.all([
        rpcRows<TimeGroupSql>(ctx.db, "report_time_groups", {
          ...filterArgs(ctx.ws.id, sqlFilter),
          p_group1: sqlGroupBy(query.groupBy),
          p_group2: thenBy === null ? null : sqlGroupBy(thenBy),
        }),
        entriesPage(ctx, sqlFilter, page),
      ]);
    }
    let groupRows = sqlRows;
    const groupOf = new Map<string, { id: string; name: string; sortOrder: number }>();
    if (groups) for (const g of groups.taskGroups) for (const t of g.taskIds) groupOf.set(t, { id: g.id, name: g.name, sortOrder: g.sortOrder });
    if (usesTaskGroups && groups) {
      if (query.groupBy === "task_group") groupRows = mergeTaskGroupRows(groupRows, 1, groupOf);
      if (thenBy === "task_group") groupRows = mergeTaskGroupRows(groupRows, 2, groupOf);
    }
    const costVisible = ctx.role === "owner";
    let usage: UsageGroups | null = null;
    if (query.usage) {
      const usageRows = await rpcRows<UsageRowSql>(ctx.db, "usage_rows", { p_ws: ctx.ws.id, p_from: query.filter.from, p_to: query.filter.to });
      usage = buildUsageGroups(usageRows, sqlFilter, query.groupBy, thenBy, costVisible, groupOf);
    }
    return {
      ok: true,
      report: {
        filter: query.filter,
        moneyVisible,
        groups: buildTimeGroups(groupRows, query.filter, query.groupBy, thenBy, moneyVisible),
        entries,
        usage,
        costVisible,
      },
    };
  } catch (error) {
    if (error instanceof TooManyEntries) return { ok: false, error: "Too many entries to group by Asana task. Choose a shorter date range." };
    console.error("Time report failed", error);
    return { ok: false, error: "The time report could not be loaded. Try again." };
  }
}

/** One page of the Time report's entry list. Every role sees the entries they can read. */
export async function loadTimeEntries(slug: string, filter: EntryFilter, page: TimePage = {}): Promise<Result<{ entries: TimeEntriesPage }>> {
  const invalid = filterError(filter, TIME_MAX_DAYS);
  if (invalid) return { ok: false, error: invalid };
  const p = pageOf(page);
  if (!p) return { ok: false, error: "That page of entries is not valid. Reload the page." };
  const c = await reportContext(slug, "member");
  if (!c.ok) return c;
  try {
    return { ok: true, entries: await entriesPage(c.ctx, await expanded(c.ctx, filter), p) };
  } catch (error) {
    console.error("Time entries failed", error);
    return { ok: false, error: "The entries could not be loaded. Try again." };
  }
}

/** The entries that match the filter as CSV, in the given sort. Money columns for owner, admin and manager. */
export async function exportTimeCsv(
  slug: string,
  filter: EntryFilter,
  sort: { sort?: TimeSort; desc?: boolean } = {},
): Promise<Result<{ csv: string; filename: string }>> {
  const invalid = filterError(filter, TIME_MAX_DAYS);
  if (invalid) return { ok: false, error: invalid };
  const p = pageOf({ ...sort, limit: 1 });
  if (!p) return { ok: false, error: "That sort is not valid. Reload the page." };
  const c = await reportContext(slug, "member");
  if (!c.ok) return c;
  try {
    // The task groups, for the "Task group" column and for a filter by group.
    const groups = await loadGroups(c.ctx.db, c.ctx.ws.id);
    const groupName = new Map<string, string>();
    for (const g of groups.taskGroups) for (const t of g.taskIds) groupName.set(t, g.name);
    const taskGroupOf = (taskId: string) => groupName.get(taskId);
    const sqlFilter = await expanded(c.ctx, filter, groups);
    if (usesAsana(sqlFilter)) {
      const all = sortEntryRows(await allEntriesWithAsana(c.ctx, sqlFilter), p.sort, p.desc);
      return {
        ok: true,
        csv: timeEntriesCsv(all.map(toTimeEntryRow), atLeast(c.ctx.role, "manager"), taskGroupOf),
        filename: `time-${filter.from}-to-${filter.to}.csv`,
      };
    }
    // report_time_entries pages with its own p_limit and p_offset, PAGE_ROWS at a time.
    const rows: TimeEntrySql[] = [];
    for (;;) {
      const { data, error } = await c.ctx.db.rpc("report_time_entries", {
        ...filterArgs(c.ctx.ws.id, sqlFilter),
        p_sort: p.sort,
        p_desc: p.desc,
        p_limit: PAGE_ROWS,
        p_offset: rows.length,
      });
      if (error) throw new Error(`report_time_entries: ${error.message}`);
      const page = (data ?? []) as TimeEntrySql[];
      rows.push(...page);
      if (page.length < PAGE_ROWS) break;
      if (rows.length >= CSV_MAX_ROWS) {
        return { ok: false, error: "Too many entries for one file. Choose a shorter date range." };
      }
    }
    // The Asana task of each entry, for the "Asana task" column.
    const withTasks = withAsana(rows, await asanaOfEntries(c.ctx, filter.from, filter.to));
    return {
      ok: true,
      csv: timeEntriesCsv(withTasks.map(toTimeEntryRow), atLeast(c.ctx.role, "manager"), taskGroupOf),
      filename: `time-${filter.from}-to-${filter.to}.csv`,
    };
  } catch (error) {
    console.error("Time CSV export failed", error);
    return { ok: false, error: "The export could not be made. Try again." };
  }
}
