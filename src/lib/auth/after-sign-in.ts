import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { safeNext } from "../safe-next";

/**
 * Runs right after a session is created: links the person's invited and same-domain
 * memberships, then returns the path to send them to: /start when they belong to no
 * workspace, else a valid `next`, else the first workspace's Time screen.
 */
export async function afterSignIn(
  supabase: SupabaseClient,
  userId: string,
  next: string | null | undefined,
): Promise<string> {
  const { error } = await supabase.rpc("claim_memberships");
  if (error) throw new Error(`Could not link memberships: ${error.message}`);

  // An account scheduled for deletion: signing in again is how the person cancels it.
  const { data: due } = await supabase.rpc("account_deletion_status");
  if (typeof due === "string") return "/account";

  const { data, error: readError } = await supabase
    .from("members")
    .select("workspace:workspaces!inner(slug, name)")
    .eq("user_id", userId)
    .is("archived_at", null)
    .returns<{ workspace: { slug: string; name: string } }[]>();
  if (readError) throw new Error(`Could not read memberships: ${readError.message}`);

  const first = (data ?? [])
    .map((row) => row.workspace)
    .sort((a, b) => a.name.localeCompare(b.name))[0];
  // A person with no workspace can only create one, whatever page they started from.
  if (!first) return "/start";

  const target = safeNext(next);
  if (target && target !== "/" && !target.startsWith("/sign-in")) return target;
  return `/w/${first.slug}/time`;
}
