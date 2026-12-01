"use server";

// Server actions the report screens call from the browser. Each one wraps a report loader, which
// finds the caller's membership from the slug and reads with the caller's own session.

import { monthEndOf } from "@/domain/reports/dates";
import type { EntryFilter } from "@/domain/reports/filter";
import { isId, type Result } from "../act";
import { ENTRY_COLUMNS, loadWorkspace, membershipFor, toEntry, type EntryRow } from "../time-data";
import type { Entry } from "../time-types";
import { createServerSupabase } from "@/lib/supabase/server";
import { exportTimeCsv, loadTimeReport, type TimeGroup, type TimeSort } from "./time";

export type BreakdownLine = { key: string; label: string; minutes: number; filter: EntryFilter };

/** Hours of one project in one month by task and by person: the Retainers report's expanded row. */
export async function retainerBreakdown(
  slug: string,
  projectId: string,
  month: string,
): Promise<Result<{ byTask: BreakdownLine[]; byPerson: BreakdownLine[] }>> {
  if (!isId(projectId)) return { ok: false, error: "Choose a retainer." };
  const filter: EntryFilter = { from: month, to: monthEndOf(month), projectIds: [projectId] };
  const [tasks, people] = await Promise.all([
    loadTimeReport(slug, { filter, groupBy: "task", limit: 1 }),
    loadTimeReport(slug, { filter, groupBy: "person", limit: 1 }),
  ]);
  if (!tasks.ok) return tasks;
  if (!people.ok) return people;
  const lines = (groups: TimeGroup[]) =>
    groups
      .map((g) => ({ key: g.key, label: g.label, minutes: g.minutes, filter: g.filter }))
      .sort((a, b) => b.minutes - a.minutes);
  return { ok: true, byTask: lines(tasks.report.groups.groups), byPerson: lines(people.report.groups.groups) };
}

/** The Time report's CSV for the filter, in the given sort. */
export async function timeCsv(
  slug: string,
  filter: EntryFilter,
  sort: { sort?: TimeSort; desc?: boolean },
): Promise<Result<{ csv: string; filename: string }>> {
  return exportTimeCsv(slug, filter, sort);
}

/** One entry with its start and end times, for the entry dialog. Only rows the caller may read. */
export async function entryForEdit(slug: string, id: string): Promise<Result<{ entry: Entry; notesRequired: boolean }>> {
  if (!isId(id)) return { ok: false, error: "That entry no longer exists. Reload the page." };
  const membership = await membershipFor(slug);
  if (!membership) return { ok: false, error: "You are not a member of this workspace." };
  const db = await createServerSupabase();
  const workspace = await loadWorkspace(db, membership.workspaceId);
  const { data, error } = await db
    .from("time_entries")
    .select(ENTRY_COLUMNS)
    .eq("workspace_id", workspace.id)
    .eq("id", id)
    .maybeSingle<EntryRow>();
  if (error) return { ok: false, error: "The entry could not be loaded. Try again." };
  if (!data) return { ok: false, error: "That entry no longer exists. Reload the page." };
  return { ok: true, entry: toEntry(data, workspace.timezone), notesRequired: workspace.notesRequired };
}
