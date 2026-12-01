"use server";

// Server actions for the timer window: the person's recent project and task pairs, and their
// setting to open the window when a timer starts (member_prefs, 0023).

import type { Pair } from "@/domain/timer-window";
import { context, fail, type Result } from "./act";

/**
 * The person's latest entries' project and task pairs, newest first and distinct, at most 12.
 * The window keeps the pairs the person may still log to (recentPairs).
 */
export async function recentEntryPairs(slug: string): Promise<Result<{ pairs: Pair[] }>> {
  const c = await context(slug);
  if (!c.ok) return c;
  const { m, db } = c.ctx;
  const { data, error } = await db
    .from("time_entries")
    .select("project_id, task_id")
    .eq("workspace_id", m.workspaceId)
    .eq("member_id", m.memberId)
    .order("entry_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(60);
  if (error) return fail("Recent entries could not be loaded.");
  const seen = new Set<string>();
  const pairs: Pair[] = [];
  for (const row of data ?? []) {
    const key = `${row.project_id}:${row.task_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push({ projectId: row.project_id as string, taskId: row.task_id as string });
    if (pairs.length === 12) break;
  }
  return { ok: true, pairs };
}

/** Turns the person's "Open the timer window when a timer starts" setting on or off. */
export async function setTimerWindowAuto(slug: string, on: boolean): Promise<Result> {
  if (typeof on !== "boolean") return fail("Choose on or off.");
  const c = await context(slug);
  if (!c.ok) return c;
  const { m, db } = c.ctx;
  const { error } = await db
    .from("member_prefs")
    .upsert({ member_id: m.memberId, timer_window_auto: on, updated_at: new Date().toISOString() });
  return error ? fail("The setting could not be saved. Try again.") : { ok: true };
}
