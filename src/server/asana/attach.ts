import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isAsanaGid } from "@/domain/asana/tasks";

// Checks an Asana task chosen for an entry, timer or usage entry with the person's own session:
// the task must be cached under an Asana project linked to the entry's tracker project, and its
// name comes from the cache, never from the browser.

export type AttachedTask = { gid: string; name: string };

export async function checkAsanaTask(
  db: SupabaseClient,
  workspaceId: string,
  projectId: string,
  gid: unknown,
): Promise<{ ok: true; task: AttachedTask | null } | { ok: false; error: string }> {
  if (gid === null || gid === undefined || gid === "") return { ok: true, task: null };
  if (!isAsanaGid(gid)) return { ok: false, error: "Choose an Asana task from the list." };
  const { data: links } = await db.from("project_asana_links").select("asana_project_gid").eq("workspace_id", workspaceId).eq("project_id", projectId);
  const gids = (links ?? []).map((l) => l.asana_project_gid as string);
  if (gids.length === 0) return { ok: false, error: "This project has no Asana project linked. Choose the task again." };
  const { data } = await db.from("asana_tasks").select("name").eq("workspace_id", workspaceId).eq("asana_task_gid", gid).in("asana_project_gid", gids).limit(1);
  const name = data?.[0]?.name as string | undefined;
  if (!name) return { ok: false, error: "That Asana task is not in a project linked to this project." };
  return { ok: true, task: { gid, name: name.slice(0, 1000) } };
}
