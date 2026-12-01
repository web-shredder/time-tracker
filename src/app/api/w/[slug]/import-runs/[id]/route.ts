import { getSession } from "@/lib/session";
import { createServerSupabase } from "@/lib/supabase/server";

// The progress row of one Harvest import (migration 0034), for the import screen to poll while
// the import's server action runs. Owners only, like the import; the read is scoped to the caller's
// workspace and to the person who started the run, and row-level security also limits it to owners.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(_request: Request, ctx: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await ctx.params;
  const session = await getSession();
  const membership = session?.memberships.find((m) => m.slug === slug);
  if (!membership || membership.role !== "owner") return Response.json({ error: "Not found" }, { status: 404 });
  if (!UUID.test(id)) return Response.json({ error: "Not found" }, { status: 404 });
  const db = await createServerSupabase();
  const { data, error } = await db
    .from("import_runs")
    .select("status, dry_run, phase_kind, phase, step, steps, records, inserted, updated, skipped")
    .eq("id", id)
    .eq("workspace_id", membership.workspaceId)
    .eq("member_id", membership.memberId)
    .maybeSingle();
  if (error) return Response.json({ error: "Could not read the import" }, { status: 500 });
  return Response.json({ run: data ?? null }, { headers: { "Cache-Control": "no-store" } });
}
