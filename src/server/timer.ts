"use server";

// The running timer. One row per person in `timers` (0001), written with the person's own
// session, so row-level security decides (0002: each person writes only their own timer and
// may start one only on a project they can log to). Elapsed time is always derived from
// started_at on the server.

import { timerEntry } from "@/domain/timer";
import { zonedToUtc } from "@/domain/zoned";
import { createServerSupabase } from "@/lib/supabase/server";
import { checkAsanaTask } from "./asana/attach";
import { friendlyDbError, isUuid, NOTE_MAX } from "./entry-rules";
import { writeEntry, type EntryContext } from "./entry-write";
import { logoUrl } from "./logos/url";
import { loadWorkspace, membershipFor } from "./time-data";
import type { Entry } from "./time-types";
import type { RunningTimer, TimerResult, TimerState } from "./timer-types";

const NO_ACCESS = "You are not a member of this workspace.";

async function context(slug: string): Promise<EntryContext | null> {
  if (typeof slug !== "string") return null;
  const membership = await membershipFor(slug);
  if (!membership) return null;
  const supabase = await createServerSupabase();
  const workspace = await loadWorkspace(supabase, membership.workspaceId);
  return { membership, supabase, workspace };
}

type TimerRow = {
  project_id: string;
  task_id: string;
  note: string;
  started_at: string;
  project: { name: string; client: { name: string; logo_path: string | null } | null } | null;
  task: { name: string } | null;
  asana_task_gid: string | null;
  asana_task_name: string | null;
};

const TIMER_COLUMNS =
  "project_id, task_id, note, started_at, asana_task_gid, asana_task_name, project:projects!inner(name, client:clients!inner(name, logo_path)), task:tasks!inner(name)";

async function readTimer(ctx: EntryContext): Promise<{ ok: true; timer: RunningTimer | null } | { ok: false }> {
  const { data, error } = await ctx.supabase
    .from("timers")
    .select(TIMER_COLUMNS)
    .eq("workspace_id", ctx.membership.workspaceId)
    .eq("member_id", ctx.membership.memberId)
    .maybeSingle<TimerRow>();
  if (error) {
    console.error("Could not read the timer", error.message);
    return { ok: false };
  }
  if (!data) return { ok: true, timer: null };
  return {
    ok: true,
    timer: {
      projectId: data.project_id,
      taskId: data.task_id,
      note: data.note,
      startedAt: new Date(data.started_at).toISOString(),
      projectName: data.project?.name ?? "Project",
      clientName: data.project?.client?.name ?? "",
      clientLogoUrl: logoUrl(data.project?.client?.logo_path),
      taskName: data.task?.name ?? "Task",
      asana: data.asana_task_gid ? { gid: data.asana_task_gid, name: data.asana_task_name ?? "" } : null,
    },
  };
}

/** The caller's running timer in this workspace, or null. */
export async function getTimer(slug: string): Promise<TimerResult<TimerState>> {
  const ctx = await context(slug);
  if (!ctx) return { ok: false, error: NO_ACCESS };
  const read = await readTimer(ctx);
  if (!read.ok) return { ok: false, error: "The timer could not be loaded. Try again." };
  return { ok: true, timer: read.timer, serverNow: new Date().toISOString() };
}

/**
 * Writes the running timer's entry (source "timer") and then deletes the timer row. When the
 * entry is refused, the timer keeps running and the error is returned.
 */
async function stopRunning(
  ctx: EntryContext,
  timer: RunningTimer,
  note: string,
): Promise<TimerResult<{ entry: Entry }>> {
  const trimmed = note.trim();
  if (ctx.workspace.notesRequired && trimmed === "") {
    return { ok: false, error: "This workspace requires a note. Add one to stop the timer.", needsNote: true };
  }
  const run = timerEntry(new Date(timer.startedAt), new Date(), ctx.workspace.timezone);
  const tz = ctx.workspace.timezone;
  const saved = await writeEntry(
    ctx,
    {
      memberId: ctx.membership.memberId,
      projectId: timer.projectId,
      taskId: timer.taskId,
      entryDate: run.entryDate,
      minutes: run.minutes,
      note: trimmed,
      startsAt: run.start !== null ? zonedToUtc(run.entryDate, run.start, tz) : undefined,
      endsAt: run.start !== null ? zonedToUtc(run.entryDate, run.start + run.minutes, tz) : undefined,
      asanaTaskGid: timer.asana?.gid ?? undefined,
    },
    "timer",
  );
  if (!saved.ok) return saved;

  // Delete only the timer that was stopped, so a timer started meanwhile in another tab stays.
  const { error } = await ctx.supabase
    .from("timers")
    .delete()
    .eq("workspace_id", ctx.membership.workspaceId)
    .eq("member_id", ctx.membership.memberId)
    .eq("started_at", timer.startedAt);
  if (error) console.error("The timer entry was saved but the timer row was not deleted", error.message);
  return { ok: true, entry: saved.entry };
}

function cleanNote(value: unknown): string | null {
  const note = typeof value === "string" ? value.trim() : "";
  return note.length > NOTE_MAX ? null : note;
}

/**
 * Starts a timer on a project and task. A timer that is already running is stopped first and its
 * entry written; if that entry is refused, nothing starts and the error is returned.
 */
export async function startTimer(
  slug: string,
  input: { projectId: string; taskId: string; note?: string; asanaTaskGid?: string | null },
): Promise<TimerResult<TimerState & { stopped: Entry | null }>> {
  if (!input || !isUuid(input.projectId)) return { ok: false, error: "Choose a project." };
  if (!isUuid(input.taskId)) return { ok: false, error: "Choose a task." };
  const note = cleanNote(input.note);
  if (note === null) return { ok: false, error: `Keep the note under ${NOTE_MAX} characters.` };
  const ctx = await context(slug);
  if (!ctx) return { ok: false, error: NO_ACCESS };

  const { data: allowed, error: taskError } = await ctx.supabase
    .from("project_tasks")
    .select("task_id")
    .eq("workspace_id", ctx.membership.workspaceId)
    .eq("project_id", input.projectId)
    .eq("task_id", input.taskId)
    .maybeSingle();
  if (taskError) return { ok: false, error: "The timer could not be started. Try again." };
  if (!allowed) return { ok: false, error: "Choose a task that belongs to this project." };
  const asana = await checkAsanaTask(ctx.supabase, ctx.membership.workspaceId, input.projectId, input.asanaTaskGid);
  if (!asana.ok) return asana;

  let stopped: Entry | null = null;
  const current = await readTimer(ctx);
  if (!current.ok) return { ok: false, error: "The timer could not be started. Try again." };
  if (current.timer) {
    const result = await stopRunning(ctx, current.timer, current.timer.note);
    if (!result.ok) {
      return {
        ok: false,
        error: result.needsNote
          ? "The running timer needs a note before it can stop. Stop it first."
          : `The running timer could not stop: ${result.error}`,
      };
    }
    stopped = result.entry;
  }

  const { error } = await ctx.supabase.from("timers").upsert(
    {
      member_id: ctx.membership.memberId,
      workspace_id: ctx.membership.workspaceId,
      project_id: input.projectId,
      task_id: input.taskId,
      note,
      started_at: new Date().toISOString(),
      asana_task_gid: asana.task?.gid ?? null,
      asana_task_name: asana.task?.name ?? null,
    },
    { onConflict: "member_id" },
  );
  if (error) {
    const refused = error.code === "42501" || /row-level security/i.test(error.message);
    return { ok: false, error: refused ? "You cannot log time to this project." : "The timer could not be started. Try again." };
  }
  const read = await readTimer(ctx);
  if (!read.ok || !read.timer) return { ok: false, error: "The timer could not be started. Try again." };
  return { ok: true, timer: read.timer, serverNow: new Date().toISOString(), stopped };
}

/**
 * Stops the running timer and writes its entry. `note`, when given, replaces the timer's note.
 * When the workspace requires a note and there is none, returns needsNote and the timer keeps
 * running.
 */
export async function stopTimer(slug: string, opts?: { note?: string }): Promise<TimerResult<{ entry: Entry }>> {
  const ctx = await context(slug);
  if (!ctx) return { ok: false, error: NO_ACCESS };
  const read = await readTimer(ctx);
  if (!read.ok) return { ok: false, error: "The timer could not be stopped. Try again." };
  if (!read.timer) return { ok: false, error: "No timer is running." };
  const note = opts?.note !== undefined ? cleanNote(opts.note) : read.timer.note;
  if (note === null) return { ok: false, error: `Keep the note under ${NOTE_MAX} characters.` };
  return stopRunning(ctx, read.timer, note);
}

/**
 * Changes the running timer's project, task and note without stopping it. The same rules as a
 * start apply: the task must belong to the project, and row-level security lets the person write
 * only their own timer on a project they can log to (0002 timers_update).
 */
export async function updateTimer(
  slug: string,
  input: { projectId: string; taskId: string; note?: string; asanaTaskGid?: string | null },
): Promise<TimerResult<TimerState>> {
  if (!input || !isUuid(input.projectId)) return { ok: false, error: "Choose a project." };
  if (!isUuid(input.taskId)) return { ok: false, error: "Choose a task." };
  const note = cleanNote(input.note);
  if (note === null) return { ok: false, error: `Keep the note under ${NOTE_MAX} characters.` };
  const ctx = await context(slug);
  if (!ctx) return { ok: false, error: NO_ACCESS };

  const { data: allowed, error: taskError } = await ctx.supabase
    .from("project_tasks")
    .select("task_id")
    .eq("workspace_id", ctx.membership.workspaceId)
    .eq("project_id", input.projectId)
    .eq("task_id", input.taskId)
    .maybeSingle();
  if (taskError) return { ok: false, error: "The timer could not be changed. Try again." };
  if (!allowed) return { ok: false, error: "Choose a task that belongs to this project." };
  const asana = input.asanaTaskGid === undefined ? null : await checkAsanaTask(ctx.supabase, ctx.membership.workspaceId, input.projectId, input.asanaTaskGid);
  if (asana && !asana.ok) return asana;

  const current = await readTimer(ctx);
  if (!current.ok) return { ok: false, error: "The timer could not be changed. Try again." };
  if (!current.timer) return { ok: false, error: "No timer is running." };

  // Only the timer that was read: a timer restarted meanwhile in another tab is not changed.
  const { data, error } = await ctx.supabase
    .from("timers")
    .update({
      project_id: input.projectId,
      task_id: input.taskId,
      note,
      ...(asana ? { asana_task_gid: asana.task?.gid ?? null, asana_task_name: asana.task?.name ?? null } : {}),
    })
    .eq("workspace_id", ctx.membership.workspaceId)
    .eq("member_id", ctx.membership.memberId)
    .eq("started_at", current.timer.startedAt)
    .select("member_id");
  if (error) {
    const refused = error.code === "42501" || /row-level security/i.test(error.message);
    return { ok: false, error: refused ? "You cannot log time to this project." : "The timer could not be changed. Try again." };
  }
  if (!data || data.length === 0) return { ok: false, error: "The timer changed in another window. Check it and try again." };
  const read = await readTimer(ctx);
  if (!read.ok || !read.timer) return { ok: false, error: "The timer could not be changed. Try again." };
  return { ok: true, timer: read.timer, serverNow: new Date().toISOString() };
}

/** How far back Undo may restore a timer: the longest run a stop writes. */
const UNDO_MAX_MS = 24 * 60 * 60 * 1000;

/**
 * Undoes a stop: starts the timer again from its original start and deletes the entry the stop
 * wrote. Refused while another timer runs. The timer is written first and removed again when the
 * entry cannot be deleted (a closed month, an entry changed meanwhile), so nothing is lost.
 */
export async function undoTimerStop(
  slug: string,
  input: { entryId: string; projectId: string; taskId: string; note?: string; startedAt: string },
): Promise<TimerResult<TimerState>> {
  if (!input || !isUuid(input.entryId) || !isUuid(input.projectId) || !isUuid(input.taskId)) {
    return { ok: false, error: "That entry was not found." };
  }
  const note = cleanNote(input.note);
  if (note === null) return { ok: false, error: `Keep the note under ${NOTE_MAX} characters.` };
  const started = typeof input.startedAt === "string" ? Date.parse(input.startedAt) : NaN;
  const now = Date.now();
  if (!Number.isFinite(started) || started > now || now - started > UNDO_MAX_MS) {
    return { ok: false, error: "This stop can no longer be undone. Edit the entry instead." };
  }
  const ctx = await context(slug);
  if (!ctx) return { ok: false, error: NO_ACCESS };

  const current = await readTimer(ctx);
  if (!current.ok) return { ok: false, error: "The stop could not be undone. Try again." };
  if (current.timer) return { ok: false, error: "A timer is running. Stop it before you undo." };

  // The entry must still be the one the stop wrote: the person's own, same project and task.
  const { data: entry, error: readError } = await ctx.supabase
    .from("time_entries")
    .select("id")
    .eq("id", input.entryId)
    .eq("workspace_id", ctx.membership.workspaceId)
    .eq("member_id", ctx.membership.memberId)
    .eq("project_id", input.projectId)
    .eq("task_id", input.taskId)
    .maybeSingle();
  if (readError) return { ok: false, error: "The stop could not be undone. Try again." };
  if (!entry) return { ok: false, error: "The entry changed, so the stop cannot be undone. Edit the entry instead." };

  const startedAt = new Date(started).toISOString();
  const { error: insertError } = await ctx.supabase.from("timers").insert({
    member_id: ctx.membership.memberId,
    workspace_id: ctx.membership.workspaceId,
    project_id: input.projectId,
    task_id: input.taskId,
    note,
    started_at: startedAt,
  });
  if (insertError) {
    const refused = insertError.code === "42501" || /row-level security/i.test(insertError.message);
    return { ok: false, error: refused ? "You cannot log time to this project." : "The stop could not be undone. Try again." };
  }

  const { data: deleted, error: deleteError } = await ctx.supabase
    .from("time_entries")
    .delete()
    .eq("id", input.entryId)
    .eq("workspace_id", ctx.membership.workspaceId)
    .select("id");
  if (deleteError || !deleted || deleted.length === 0) {
    await ctx.supabase
      .from("timers")
      .delete()
      .eq("workspace_id", ctx.membership.workspaceId)
      .eq("member_id", ctx.membership.memberId)
      .eq("started_at", startedAt);
    return {
      ok: false,
      error: deleteError ? friendlyDbError(deleteError, "The stop could not be undone. Try again.") : "The stop could not be undone. Try again.",
    };
  }

  const read = await readTimer(ctx);
  if (!read.ok || !read.timer) return { ok: false, error: "The timer could not be loaded. Try again." };
  return { ok: true, timer: read.timer, serverNow: new Date().toISOString() };
}

/** Deletes the running timer without writing an entry. */
export async function discardTimer(slug: string): Promise<TimerResult> {
  const ctx = await context(slug);
  if (!ctx) return { ok: false, error: NO_ACCESS };
  const { error } = await ctx.supabase
    .from("timers")
    .delete()
    .eq("workspace_id", ctx.membership.workspaceId)
    .eq("member_id", ctx.membership.memberId);
  if (error) return { ok: false, error: "The timer could not be discarded. Try again." };
  return { ok: true };
}
