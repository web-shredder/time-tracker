import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DAY_MINUTES, maxMinutesFor } from "@/domain/duration";
import { utcToZoned } from "@/domain/zoned";
import type { Membership } from "@/lib/session";
import { taskGidFromUrl } from "@/domain/asana/tasks";
import { checkAsanaTask } from "./asana/attach";
import { friendlyDbError, validateEntryInput } from "./entry-rules";
import { ENTRY_COLUMNS, toEntry, type EntryRow, type WorkspaceSettings } from "./time-data";
import type { Entry, EntryCalendarLink, Result, SaveEntryInput } from "./time-types";

export type EntryContext = { membership: Membership; supabase: SupabaseClient; workspace: WorkspaceSettings };

/**
 * Validates and writes one entry with the caller's own Supabase session, so row-level security
 * and the month-lock trigger decide. Updates when `input.id` is set; otherwise inserts with
 * `source`. Shared by saveEntry (manual or assistant), stopTimer (timer) and the calendar
 * suggestions (calendar), which pass the event the new entry is logged from as `link`.
 */
export async function writeEntry(
  ctx: EntryContext,
  input: SaveEntryInput,
  source: "manual" | "timer" | "assistant" | "calendar",
  link?: EntryCalendarLink,
): Promise<Result<{ entry: Entry }>> {
  // An imported entry over one day (migration 0011) may keep a duration up to one week when it is
  // edited. Every other entry, and every new one, stays within one day.
  let maxMinutes = DAY_MINUTES;
  if (input?.id && typeof input.minutes === "number" && input.minutes > DAY_MINUTES) {
    const { data: existing } = await ctx.supabase
      .from("time_entries")
      .select("minutes, source, harvest_id")
      .eq("id", input.id)
      .eq("workspace_id", ctx.membership.workspaceId)
      .maybeSingle<{ minutes: number; source: string; harvest_id: number | null }>();
    if (existing && existing.source === "import" && existing.harvest_id !== null) {
      maxMinutes = maxMinutesFor(existing.minutes);
    }
  }
  const checked = validateEntryInput(input, ctx.workspace.notesRequired, maxMinutes);
  if (!checked.ok) return checked;
  const e = checked.entry;

  if (e.startsAt && e.endsAt) {
    const start = utcToZoned(e.startsAt, ctx.workspace.timezone);
    if (start.date !== e.entryDate) return { ok: false, error: "The start time must be on the entry's date." };
  }

  const { data: allowed, error: taskError } = await ctx.supabase
    .from("project_tasks")
    .select("task_id")
    .eq("project_id", e.projectId)
    .eq("task_id", e.taskId)
    .eq("workspace_id", ctx.membership.workspaceId)
    .maybeSingle();
  if (taskError) return { ok: false, error: "The entry could not be saved. Try again." };
  if (!allowed) return { ok: false, error: "Choose a task that belongs to this project." };

  // The Asana task: from the picker (checked against the project's links, name from the cache),
  // or from an Asana task URL pasted into the note when the picker sent nothing.
  let asana: { asana_task_gid: string | null; asana_task_name: string | null } | null = null;
  const pastedGid = input.asanaTaskGid === undefined ? taskGidFromUrl(e.note) : null;
  if (input.asanaTaskGid !== undefined || pastedGid) {
    const checked = await checkAsanaTask(ctx.supabase, ctx.membership.workspaceId, e.projectId, input.asanaTaskGid ?? pastedGid);
    if (!checked.ok && input.asanaTaskGid !== undefined) return checked;
    if (checked.ok) asana = { asana_task_gid: checked.task?.gid ?? null, asana_task_name: checked.task?.name ?? null };
  }

  const row = {
    workspace_id: ctx.membership.workspaceId,
    member_id: e.memberId,
    project_id: e.projectId,
    task_id: e.taskId,
    entry_date: e.entryDate,
    minutes: e.minutes,
    note: e.note,
    starts_at: e.startsAt,
    ends_at: e.endsAt,
    ...(asana ?? {}),
    // An explicit flag; the database keeps it only for an owner, an admin or the project's manager (migration 0048).
    ...(typeof input.billable === "boolean" ? { billable: input.billable } : {}),
  };

  if (e.id) {
    const { data, error } = await ctx.supabase
      .from("time_entries")
      .update(row)
      .eq("id", e.id)
      .eq("workspace_id", ctx.membership.workspaceId)
      .select(ENTRY_COLUMNS)
      .returns<EntryRow[]>();
    if (error) return { ok: false, error: friendlyDbError(error, "The entry could not be saved. Try again.") };
    if (!data || data.length === 0) return { ok: false, error: "That entry was not found, or you cannot edit it." };
    return { ok: true, entry: toEntry(data[0], ctx.workspace.timezone) };
  }

  const { data, error } = await ctx.supabase
    .from("time_entries")
    .insert({
      ...row,
      source,
      ...(link
        ? { calendar_id: link.calendarId, calendar_event_id: link.eventId, calendar_starts_at: link.startsAt, calendar_ends_at: link.endsAt }
        : {}),
    })
    .select(ENTRY_COLUMNS)
    .returns<EntryRow[]>();
  if (error?.code === "23505" && link) return { ok: false, error: "This calendar event is already logged." };
  if (error) return { ok: false, error: friendlyDbError(error, "The entry could not be saved. Try again.") };
  if (!data || data.length === 0) return { ok: false, error: "The entry could not be saved. Try again." };
  return { ok: true, entry: toEntry(data[0], ctx.workspace.timezone) };
}
