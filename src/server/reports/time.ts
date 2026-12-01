import "server-only";
import type { EntryFilter } from "@/domain/reports/filter";
import { expandGroups } from "@/domain/groups/filter";
import {
  buildTimeGroups,
  mergeTaskGroupRows,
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
} from "@/domain/reports/time";
import { atLeast, type Result } from "../act";
import { groupLookup, loadGroups, type Groups } from "../group-data";
import { filterArgs, filterError, PAGE_ROWS, reportContext, rpcRows, type ReportCtx } from "./shared";

export type { EntryFilter, ProjectType } from "@/domain/reports/filter";
export type { TimeEntryRow, TimeFigures, TimeGroup, TimeGroupBy, TimeGroups, TimeSort } from "@/domain/reports/time";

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
};

export type TimeReportQuery = TimePage & {
  filter: EntryFilter;
  groupBy: TimeGroupBy;
  thenBy?: TimeGroupBy | null;
};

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

async function entriesPage(ctx: ReportCtx, filter: EntryFilter, page: NonNullable<ReturnType<typeof pageOf>>): Promise<TimeEntriesPage> {
  const { data, error } = await ctx.db.rpc("report_time_entries", {
    ...filterArgs(ctx.ws.id, filter),
    p_sort: page.sort,
    p_desc: page.desc,
    p_limit: page.limit,
    p_offset: page.offset,
  });
  if (error) throw new Error(`report_time_entries: ${error.message}`);
  const rows = (data ?? []) as TimeEntrySql[];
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
    const [sqlRows, entries] = await Promise.all([
      rpcRows<TimeGroupSql>(ctx.db, "report_time_groups", {
        ...filterArgs(ctx.ws.id, sqlFilter),
        p_group1: sqlGroupBy(query.groupBy),
        p_group2: thenBy === null ? null : sqlGroupBy(thenBy),
      }),
      entriesPage(ctx, sqlFilter, page),
    ]);
    let groupRows = sqlRows;
    if (usesTaskGroups && groups) {
      const groupOf = new Map<string, { id: string; name: string; sortOrder: number }>();
      for (const g of groups.taskGroups) for (const t of g.taskIds) groupOf.set(t, { id: g.id, name: g.name, sortOrder: g.sortOrder });
      if (query.groupBy === "task_group") groupRows = mergeTaskGroupRows(groupRows, 1, groupOf);
      if (thenBy === "task_group") groupRows = mergeTaskGroupRows(groupRows, 2, groupOf);
    }
    return {
      ok: true,
      report: {
        filter: query.filter,
        moneyVisible,
        groups: buildTimeGroups(groupRows, query.filter, query.groupBy, thenBy, moneyVisible),
        entries,
      },
    };
  } catch (error) {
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
    const sqlFilter = await expanded(c.ctx, filter);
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
    return {
      ok: true,
      csv: timeEntriesCsv(rows.map(toTimeEntryRow), atLeast(c.ctx.role, "manager")),
      filename: `time-${filter.from}-to-${filter.to}.csv`,
    };
  } catch (error) {
    console.error("Time CSV export failed", error);
    return { ok: false, error: "The export could not be made. Try again." };
  }
}
