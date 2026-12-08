import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { NEW_WORKSPACE_PATH } from "@/ui/Shell";
import { WorkspacesScreen } from "./WorkspacesScreen";

export const metadata: Metadata = { title: "Workspaces" };

// Reads the session, so the page renders per request.
export const instant = false;

/**
 * Workspaces: the signed-in person's own list, outside any workspace. They put the workspaces in
 * order (the first is their default, which opens after sign-in) and, when this installation lets
 * them, start a new one.
 */
export default async function WorkspacesPage() {
  const session = await getSession();
  if (!session) redirect("/sign-in?next=/workspaces");
  if (session.accountDeletionDueAt) redirect("/account");
  // With no workspace there is nothing to order: the person creates one or waits for an invitation.
  if (session.memberships.length === 0) redirect(NEW_WORKSPACE_PATH);
  const db = await createServerSupabase();
  const { data: mayCreate } = await db.rpc("may_create_workspace");

  return (
    <WorkspacesScreen
      email={session.email}
      canCreate={mayCreate === true}
      workspaces={session.memberships.map((m) => ({ slug: m.slug, name: m.name, role: m.role, logoUrl: m.logoUrl ?? null }))}
    />
  );
}
