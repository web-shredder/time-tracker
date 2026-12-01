import "server-only";
import { toCachedTask, type CachedTask } from "@/domain/asana/tasks";
import { addDays } from "@/domain/zoned";
import { asanaErrorMessage, listProjectTasks, type AsanaFetchOptions } from "./client";
import { linkedGids, loadAsanaConnection, loadSyncRows, markProjectError, setConnectionStatus, writeProjectTasks } from "./store";

// Refreshing the task cache. A project read in the last STALE_MINUTES is left alone (the picker
// calls this each time it opens); otherwise the first read of a project and one read a day are
// complete reads (open tasks plus tasks completed in the last HISTORY_DAYS), and reads in between
// ask Asana only for tasks modified since the last read (modified_since). Projects are read one
// after another, so a refresh never sends more than one request at a time for a workspace.

export const STALE_MINUTES = 5;
const FULL_EVERY_HOURS = 24;
export const HISTORY_DAYS = 180;

export type SyncResult = { ok: true; read: number; skipped: number } | { ok: false; error: string };

export async function refreshAsanaProjects(
  workspaceId: string,
  gids: string[] | "all",
  opts: { force?: boolean; maxProjects?: number; fetch?: AsanaFetchOptions } = {},
): Promise<SyncResult> {
  const conn = await loadAsanaConnection(workspaceId);
  if (!conn) return { ok: false, error: "Asana is not connected." };
  if (!conn.token) return { ok: false, error: "The saved Asana token cannot be read. Connect Asana again." };
  const linked = await linkedGids(workspaceId);
  const wanted = (gids === "all" ? linked : gids.filter((g) => linked.includes(g))).slice(0, opts.maxProjects ?? 200);
  const syncs = await loadSyncRows(workspaceId, wanted);
  const now = Date.now();
  let read = 0;
  let skipped = 0;
  let lastError: string | null = null;
  for (const gid of wanted) {
    const s = syncs.get(gid);
    const syncedAge = s?.syncedAt ? now - Date.parse(s.syncedAt) : Infinity;
    if (!opts.force && syncedAge < STALE_MINUTES * 60_000) {
      skipped++;
      continue;
    }
    const fullAge = s?.fullSyncedAt ? now - Date.parse(s.fullSyncedAt) : Infinity;
    const complete = opts.force || fullAge > FULL_EVERY_HOURS * 3_600_000;
    try {
      const since = {
        completedSince: `${addDays(new Date(now).toISOString().slice(0, 10), -HISTORY_DAYS)}T00:00:00.000Z`,
        // One minute of overlap, so a change made during the last read is not missed.
        modifiedSince: complete || !s?.syncedAt ? null : new Date(Date.parse(s.syncedAt) - 60_000).toISOString(),
      };
      const api = await listProjectTasks(conn.token, gid, since, opts.fetch);
      const estimate = conn.estimateFieldGid ? { gid: conn.estimateFieldGid, unit: conn.estimateUnit } : null;
      const rows = api.map((t) => toCachedTask(t, gid, estimate)).filter((t): t is CachedTask => t !== null);
      await writeProjectTasks(workspaceId, gid, rows, complete);
      read++;
    } catch (error) {
      lastError = asanaErrorMessage(error);
      await markProjectError(workspaceId, gid, lastError);
      // A refused token stops the run; other errors move on to the next project.
      if (lastError.startsWith("Asana refused the token")) break;
    }
  }
  await setConnectionStatus(workspaceId, lastError, read > 0 ? new Date().toISOString() : undefined);
  return lastError && read === 0 && skipped === 0 ? { ok: false, error: lastError } : { ok: true, read, skipped };
}
