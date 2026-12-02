import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { canSeeProjectFees } from "@/domain/projects/fees";

/**
 * The fee or cap (projects.budget_cents) of the projects the caller may see, through
 * public.project_fees (migration 0051): owner and admin every project, a manager-role person the
 * projects they manage, nobody else. Callers gate by canSeeProjectFees before they ask.
 *
 * Until 0051 is applied the function does not exist and the column is still selectable, so this
 * reads the column instead and applies canSeeProjectFees here; that keeps a deploy of this code safe before the migration runs, and
 * the migration safe once this code is live (0051 revokes the column the older code selected).
 */
export async function loadProjectFees(
  db: SupabaseClient,
  workspaceId: string,
  projectIds: string[] | null,
  caller: { role: string; memberId: string },
): Promise<Map<string, number | null>> {
  const args = projectIds ? { p_ws: workspaceId, p_project_ids: projectIds } : { p_ws: workspaceId };
  const { data, error } = await db.rpc("project_fees", args);
  if (!error) return new Map(((data ?? []) as { project_id: string; budget_cents: number | string | null }[]).map((r) => [r.project_id, r.budget_cents === null ? null : Number(r.budget_cents)]));
  if (error.code !== "PGRST202" && !/project_fees/.test(error.message)) throw new Error(`project_fees: ${error.message}`);
  let query = db.from("projects").select("id, budget_cents").eq("workspace_id", workspaceId);
  if (projectIds) query = query.in("id", projectIds);
  const [old, managed] = await Promise.all([
    query,
    db.from("project_members").select("project_id").eq("workspace_id", workspaceId).eq("member_id", caller.memberId).eq("is_manager", true),
  ]);
  if (old.error) throw new Error(`projects: ${old.error.message}`);
  if (managed.error) throw new Error(`project_members: ${managed.error.message}`);
  const manages = new Set((managed.data ?? []).map((r) => r.project_id as string));
  return new Map(
    (old.data ?? [])
      .filter((r) => canSeeProjectFees(caller.role, manages.has(r.id as string)))
      .map((r) => [r.id as string, r.budget_cents === null ? null : Number(r.budget_cents)]),
  );
}
