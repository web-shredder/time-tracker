"use server";

// Time entry actions. Each one finds the caller's membership from the workspace slug, then
// writes with the caller's own Supabase session, so row-level security and the month-lock
// trigger decide what is allowed. Ids from the browser are only passed through to the database.

import { planCopy } from "@/domain/copy";
import { isIsoDate, zonedToUtc } from "@/domain/zoned";
import { createServerSupabase } from "@/lib/supabase/server";
import { friendlyDbError, isUuid } from "./entry-rules";
import { writeEntry } from "./entry-write";
import {
  ENTRY_COLUMNS,
  loadEntries,
  loadPicker,
  loadWorkspace,
  membershipFor,
  toEntry,
  type EntryRow,
} from "./time-data";
import type { Entry, Labels, PickerProject, Result, SaveEntryInput } from "./time-types";

const NO_ACCESS = "You are not a member of this workspace.";
const MAX_RANGE_DAYS = 62;

async function context(slug: string) {
  if (typeof slug !== "string") return null;
  const membership = await membershipFor(slug);
  if (!membership) return null;
  const supabase = await createServerSupabase();
  const workspace = await loadWorkspace(supabase, membership.workspaceId);
  return { membership, supabase, workspace };
}

function daysBetween(from: string, to: string): number {
  return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
}

/** A person's entries from `from` to `to`, inclusive. The database returns only rows the caller may read. */
export async function listEntries(
  slug: string,
  memberId: string,
  from: string,
  to: string,
): Promise<Result<{ entries: Entry[] }>> {
  if (!isUuid(memberId)) return { ok: false, error: "Choose a person." };
  if (!isIsoDate(from) || !isIsoDate(to)) return { ok: false, error: "Enter real dates." };
  const span = daysBetween(from, to);
  if (span < 0 || span > MAX_RANGE_DAYS) return { ok: false, error: "Choose a shorter date range." };
  const ctx = await context(slug);
  if (!ctx) return { ok: false, error: NO_ACCESS };
  try {
    return { ok: true, entries: await loadEntries(ctx.supabase, ctx.workspace, memberId, from, to) };
  } catch {
    return { ok: false, error: "Entries could not be loaded. Try again." };
  }
}

/** The projects and tasks a person may log to, for the pickers. */
export async function pickerFor(
  slug: string,
  memberId: string,
): Promise<Result<{ projects: PickerProject[]; labels: Labels }>> {
  if (!isUuid(memberId)) return { ok: false, error: "Choose a person." };
  const ctx = await context(slug);
  if (!ctx) return { ok: false, error: NO_ACCESS };
  try {
    return { ok: true, ...(await loadPicker(ctx.supabase, ctx.membership.workspaceId, memberId, ctx.membership)) };
  } catch {
    return { ok: false, error: "Projects could not be loaded. Try again." };
  }
}

/**
 * Creates an entry, or updates it when `input.id` is set. `opts.source` "assistant" records that
 * the person confirmed the entry in the assistant panel.
 */
export async function saveEntry(
  slug: string,
  input: SaveEntryInput,
  opts?: { source?: "assistant" },
): Promise<Result<{ entry: Entry }>> {
  const ctx = await context(slug);
  if (!ctx) return { ok: false, error: NO_ACCESS };
  return writeEntry(ctx, input, opts?.source === "assistant" ? "assistant" : "manual");
}

/** Deletes one entry. */
export async function deleteEntry(slug: string, id: string): Promise<Result> {
  if (!isUuid(id)) return { ok: false, error: "That entry was not found." };
  const ctx = await context(slug);
  if (!ctx) return { ok: false, error: NO_ACCESS };
  const { data, error } = await ctx.supabase
    .from("time_entries")
    .delete()
    .eq("id", id)
    .eq("workspace_id", ctx.membership.workspaceId)
    .select("id");
  if (error) return { ok: false, error: friendlyDbError(error, "The entry could not be deleted. Try again.") };
  if (!data || data.length === 0) return { ok: false, error: "That entry was not found, or you cannot delete it." };
  return { ok: true };
}

/**
 * Copies a person's entries from each date in `fromDates` to the date at the same position in
 * `toDates`, keeping project, task, note, minutes and start time. Refuses when a target date
 * already has entries. Target dates in a closed month are skipped and counted. `opts.source`
 * "assistant" records that the person confirmed the copy in the assistant panel.
 */
export async function copyEntries(
  slug: string,
  memberId: string,
  fromDates: string[],
  toDates: string[],
  opts?: { source?: "assistant" },
): Promise<Result<{ entries: Entry[]; copied: number; skipped: number }>> {
  if (!isUuid(memberId)) return { ok: false, error: "Choose a person." };
  if (
    !Array.isArray(fromDates) ||
    !Array.isArray(toDates) ||
    fromDates.length === 0 ||
    fromDates.length !== toDates.length ||
    fromDates.length > 14 ||
    ![...fromDates, ...toDates].every((d) => typeof d === "string" && isIsoDate(d))
  ) {
    return { ok: false, error: "Choose the days to copy." };
  }
  const ctx = await context(slug);
  if (!ctx) return { ok: false, error: NO_ACCESS };
  const ws = ctx.membership.workspaceId;
  const tz = ctx.workspace.timezone;

  const { count, error: countError } = await ctx.supabase
    .from("time_entries")
    .select("id", { count: "exact", head: true })
    .eq("workspace_id", ws)
    .eq("member_id", memberId)
    .in("entry_date", toDates);
  if (countError) return { ok: false, error: "Entries could not be copied. Try again." };
  if ((count ?? 0) > 0) return { ok: false, error: "Those days already have entries." };

  const { data: sourceRows, error: sourceError } = await ctx.supabase
    .from("time_entries")
    .select(ENTRY_COLUMNS)
    .eq("workspace_id", ws)
    .eq("member_id", memberId)
    .in("entry_date", fromDates)
    .order("entry_date")
    .order("starts_at", { nullsFirst: true })
    .returns<EntryRow[]>();
  if (sourceError) return { ok: false, error: "Entries could not be copied. Try again." };

  const { data: locks, error: lockError } = await ctx.supabase
    .from("month_locks")
    .select("month")
    .eq("workspace_id", ws);
  if (lockError) return { ok: false, error: "Entries could not be copied. Try again." };

  const sources = (sourceRows ?? []).map((r) => toEntry(r, tz));
  const plan = planCopy(sources, fromDates, toDates, (locks ?? []).map((l) => String(l.month)));
  if (plan.rows.length === 0) return { ok: true, entries: [], copied: 0, skipped: plan.skipped };

  const rows = plan.rows.map((r) => ({
    workspace_id: ws,
    member_id: memberId,
    project_id: r.projectId,
    task_id: r.taskId,
    entry_date: r.entryDate,
    minutes: r.minutes,
    note: r.note,
    starts_at: r.start !== null ? zonedToUtc(r.entryDate, r.start, tz) : null,
    ends_at: r.start !== null && r.end !== null ? zonedToUtc(r.entryDate, r.end, tz) : null,
    source: opts?.source === "assistant" ? "assistant" : "manual",
  }));
  const { data, error } = await ctx.supabase.from("time_entries").insert(rows).select(ENTRY_COLUMNS).returns<EntryRow[]>();
  if (error) return { ok: false, error: friendlyDbError(error, "Entries could not be copied. Try again.") };
  const entries = (data ?? []).map((r) => toEntry(r, tz));
  return { ok: true, entries, copied: entries.length, skipped: plan.skipped };
}

/**
 * Copies a person's entries from the last day before `toDate` that has entries, to `toDate`.
 * Days without entries are passed over, so Monday copies from Friday and a day after time off
 * copies from the last day worked. Returns the source date, or null when no earlier day has entries.
 */
export async function copyFromLastDay(
  slug: string,
  memberId: string,
  toDate: string,
): Promise<Result<{ entries: Entry[]; copied: number; skipped: number; from: string | null }>> {
  if (!isUuid(memberId)) return { ok: false, error: "Choose a person." };
  if (typeof toDate !== "string" || !isIsoDate(toDate)) return { ok: false, error: "Choose the day to copy to." };
  const ctx = await context(slug);
  if (!ctx) return { ok: false, error: NO_ACCESS };
  const { data, error } = await ctx.supabase
    .from("time_entries")
    .select("entry_date")
    .eq("workspace_id", ctx.membership.workspaceId)
    .eq("member_id", memberId)
    .lt("entry_date", toDate)
    .order("entry_date", { ascending: false })
    .limit(1)
    .returns<{ entry_date: string }[]>();
  if (error) return { ok: false, error: "Entries could not be copied. Try again." };
  const from = data?.[0]?.entry_date ?? null;
  if (!from) return { ok: true, entries: [], copied: 0, skipped: 0, from: null };
  const res = await copyEntries(slug, memberId, [from], [toDate]);
  return res.ok ? { ...res, from } : res;
}
