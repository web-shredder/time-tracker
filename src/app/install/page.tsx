import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { syncInstallAdmins } from "@/server/install/admins";
import { InstallScreen, type InstallWorkspace } from "./InstallScreen";

export const metadata: Metadata = { title: "Installation" };

// Reads the session, so the page renders per request.
export const instant = false;

/**
 * Installation: who may create workspaces, and every workspace with counts. Not part of any
 * workspace. Only installation administrators (INSTALL_ADMIN_EMAILS, copied into
 * app.install_admins here) see it; the database checks the caller's confirmed address on every read
 * and change.
 */
export default async function InstallPage() {
  const session = await getSession();
  if (!session) redirect("/sign-in?next=/install");
  await syncInstallAdmins();
  const db = await createServerSupabase();
  const { data: isAdmin } = await db.rpc("is_install_admin");
  if (isAdmin !== true) notFound();

  const [overview, workspaces] = await Promise.all([db.rpc("install_overview"), db.rpc("install_workspaces")]);
  if (overview.error) throw new Error(`Could not read the installation settings: ${overview.error.message}`);
  if (workspaces.error) throw new Error(`Could not read the workspaces: ${workspaces.error.message}`);
  const o = overview.data as { mode: "open" | "invite"; creators: { email: string; added_at: string }[] };

  return (
    <InstallScreen
      email={session.email}
      home={session.memberships[0] ? `/w/${session.memberships[0].slug}/time` : "/start"}
      mode={o.mode}
      creators={o.creators.map((c) => c.email)}
      workspaces={(workspaces.data as Record<string, unknown>[]).map(
        (w): InstallWorkspace => ({
          id: String(w.id),
          name: String(w.name),
          createdAt: String(w.created_at),
          people: Number(w.people),
          entries: Number(w.entries),
          deletionDueAt: (w.deletion_due_at as string | null) ?? null,
        }),
      )}
    />
  );
}
