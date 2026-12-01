import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

// Hours by Asana task on one tracker project, read with the person's own session, so a member
// counts their own entries and a manager or admin everyone's (row-level security).

export type AsanaTaskHours = {
  gid: string;
  name: string;
  /** Minutes logged to the task on this project in the month. */
  monthMinutes: number;
  /** Minutes logged to the task on this project, all months. */
  totalMinutes: number;
  /** The task's estimate in minutes, when the workspace has an estimate field and the task a value. */
  estimateMinutes: number | null;
  completed: boolean;
};

export async function loadAsanaTaskHours(
  db: SupabaseClient,
  workspaceId: string,
  projectId: string,
  month: { from: string; to: string },
): Promise<AsanaTaskHours[]> {
  const [monthRows, totals] = await Promise.all([
    db
      .from("time_entries")
      .select("asana_task_gid, asana_task_name, minutes")
      .eq("workspace_id", workspaceId)
      .eq("project_id", projectId)
      .not("asana_task_gid", "is", null)
      .gte("entry_date", month.from)
      .lte("entry_date", month.to)
      .limit(20000),
    db.rpc("asana_task_minutes", { p_ws: workspaceId }),
  ]);
  if (monthRows.error) throw new Error(`Could not read entries: ${monthRows.error.message}`);
  const byGid = new Map<string, { name: string; minutes: number }>();
  for (const r of monthRows.data ?? []) {
    const gid = r.asana_task_gid as string;
    const cur = byGid.get(gid) ?? { name: (r.asana_task_name as string | null) ?? "", minutes: 0 };
    cur.minutes += r.minutes as number;
    if (!cur.name && r.asana_task_name) cur.name = r.asana_task_name as string;
    byGid.set(gid, cur);
  }
  if (byGid.size === 0) return [];
  const total = new Map<string, number>();
  for (const r of (totals.data ?? []) as { asana_task_gid: string; project_id: string; minutes: number | string }[]) {
    if (r.project_id === projectId) total.set(r.asana_task_gid, Number(r.minutes));
  }
  const gids = [...byGid.keys()];
  const { data: cached } = await db
    .from("asana_tasks")
    .select("asana_task_gid, name, estimate_minutes, completed")
    .eq("workspace_id", workspaceId)
    .in("asana_task_gid", gids.slice(0, 500));
  const info = new Map<string, { name: string; estimate: number | null; completed: boolean }>();
  for (const c of cached ?? []) {
    info.set(c.asana_task_gid as string, { name: c.name as string, estimate: (c.estimate_minutes as number | null) ?? null, completed: c.completed === true });
  }
  return gids.map((gid) => {
    const m = byGid.get(gid)!;
    const i = info.get(gid);
    return {
      gid,
      name: i?.name || m.name || "Asana task",
      monthMinutes: m.minutes,
      totalMinutes: Math.max(total.get(gid) ?? 0, m.minutes),
      estimateMinutes: i?.estimate ?? null,
      completed: i?.completed ?? false,
    };
  });
}

/** Most over estimate first (by minutes over), then tasks without an estimate by hours, most first. */
export function sortByOverEstimate(rows: AsanaTaskHours[]): AsanaTaskHours[] {
  const over = (r: AsanaTaskHours) => (r.estimateMinutes === null ? -Infinity : r.totalMinutes - r.estimateMinutes);
  return [...rows].sort((a, b) => over(b) - over(a) || b.monthMinutes - a.monthMinutes || a.name.localeCompare(b.name));
}
