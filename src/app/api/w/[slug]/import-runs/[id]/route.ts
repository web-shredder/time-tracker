import { isDemoRequest } from "@/lib/demo/request";
import { getSession } from "@/lib/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { RUN_COLUMNS, runState, type RunRecord } from "@/server/harvest/progress";

// One Harvest import's progress row (migrations 0034 and 0041), for the import screen to poll
// while the import runs, including after a reload. Owners only, like the import: the read is
// scoped to the caller's workspace, and row-level security also limits it to owners.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(_request: Request, ctx: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await ctx.params;
  if (await isDemoRequest()) return Response.json({ error: "Not found" }, { status: 404 });
  const session = await getSession();
  const membership = session?.memberships.find((m) => m.slug === slug);
  if (!membership || membership.role !== "owner") return Response.json({ error: "Not found" }, { status: 404 });
  if (!UUID.test(id)) return Response.json({ error: "Not found" }, { status: 404 });
  const db = await createServerSupabase();
  const { data, error } = await db
    .from("import_runs")
    .select(RUN_COLUMNS)
    .eq("id", id)
    .eq("workspace_id", membership.workspaceId)
    .maybeSingle<RunRecord>();
  if (error) return Response.json({ error: "Could not read the import" }, { status: 500 });
  const run = data ? { ...data, state: runState(data) } : null;
  return Response.json({ run }, { headers: { "Cache-Control": "no-store" } });
}
