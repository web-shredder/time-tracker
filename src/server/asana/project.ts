import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadAsanaTaskHours, sortByOverEstimate, type AsanaTaskHours } from "./hours";
import type { AsanaLink } from "./actions";
import { loadAsanaConnection } from "./store";

export type ProjectAsana = {
  links: AsanaLink[];
  canEdit: boolean;
  connected: boolean;
  hours: AsanaTaskHours[];
  hasEstimates: boolean;
};

/**
 * The project page's Asana data: links the caller can read, whether they may link (owner and
 * admin), and hours by Asana task for the month [from, toExclusive).
 */
export async function loadProjectAsana(
  _slug: string,
  db: SupabaseClient,
  workspaceId: string,
  projectId: string,
  month: { from: string; to: string },
  isAdmin: boolean,
): Promise<ProjectAsana> {
  const lastDay = new Date(Date.parse(`${month.to}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const [{ data: links }, hours, conn] = await Promise.all([
    db.from("project_asana_links").select("asana_project_gid, name").eq("workspace_id", workspaceId).eq("project_id", projectId).order("name"),
    loadAsanaTaskHours(db, workspaceId, projectId, { from: month.from, to: lastDay }).catch(() => [] as AsanaTaskHours[]),
    // The connection row is read with the secret key; only whether it exists and has an estimate
    // field reaches the page.
    loadAsanaConnection(workspaceId).catch(() => null),
  ]);
  return {
    links: (links ?? []).map((l) => ({ projectId, asanaProjectGid: l.asana_project_gid as string, name: (l.name as string) || "Asana project" })),
    canEdit: isAdmin,
    connected: Boolean(conn?.token),
    hours: sortByOverEstimate(hours),
    hasEstimates: Boolean(conn?.estimateFieldGid) && hours.some((h) => h.estimateMinutes !== null),
  };
}
