import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { compareWorkspaces, placeOf } from "@/domain/workspaces/order";
import { DEMO_COOKIE } from "../demo/token";
import { safeNext } from "../safe-next";

/**
 * Runs right after a session is created: links the person's invited and same-domain
 * memberships, then returns the path to send them to: /start when they belong to no
 * workspace, else a valid `next`, else the Time screen of their default workspace (the first in
 * their own order, src/domain/workspaces/order.ts).
 */
export async function afterSignIn(
  supabase: SupabaseClient,
  userId: string,
  next: string | null | undefined,
): Promise<string> {
  // Signing in replaces a visit to the public demo: its cookie goes, so the demo's pages no longer
  // open as the demo in this browser.
  try {
    (await cookies()).delete(DEMO_COOKIE);
  } catch (error) {
    unstable_rethrow(error);
    // Outside a request that can set cookies (tests).
  }
  const { error } = await supabase.rpc("claim_memberships");
  if (error) throw new Error(`Could not link memberships: ${error.message}`);

  // An account scheduled for deletion: signing in again is how the person cancels it.
  const { data: due } = await supabase.rpc("account_deletion_status");
  if (typeof due === "string") return "/account";

  const { data, error: readError } = await supabase
    .from("members")
    .select("prefs:member_prefs(workspace_position), workspace:workspaces!inner(slug, name)")
    .eq("user_id", userId)
    .is("archived_at", null)
    .returns<{ prefs: unknown; workspace: { slug: string; name: string } }[]>();
  if (readError) throw new Error(`Could not read memberships: ${readError.message}`);

  const first = (data ?? [])
    .map((row) => ({ ...row.workspace, position: placeOf(row.prefs) }))
    .sort(compareWorkspaces)[0];
  // A person with no workspace can only create one, whatever page they started from.
  if (!first) return "/start";

  const target = safeNext(next);
  if (target && target !== "/" && !target.startsWith("/sign-in")) return target;
  return `/w/${first.slug}/time`;
}
