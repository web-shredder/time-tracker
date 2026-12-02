"use server";

import { refresh } from "next/cache";
import { createServerSupabase } from "@/lib/supabase/server";
import { createServiceSupabase } from "@/lib/supabase/service";
import { fail, type Result } from "@/server/act";
import { deliverInvitation, workspaceInvitationLink } from "@/server/invitations/deliver";
import type { InvitationOutcome } from "@/server/invitations/send";

// The Installation page's actions. Each calls a database function with the caller's own session;
// the function checks the caller's confirmed address against app.install_admins (migration 0040).

async function call(fn: string, args: Record<string, unknown>): Promise<Result> {
  const db = await createServerSupabase();
  const { error } = await db.rpc(fn, args);
  if (error) {
    if (["42501", "22023", "23505", "P0001"].includes(error.code ?? "")) return fail(error.message);
    console.error("Installation action failed", error.code, error.message);
    return fail("Could not save the change. Try again.");
  }
  refresh();
  return { ok: true };
}

export async function setCreationMode(mode: "open" | "invite"): Promise<Result> {
  return call("install_set_creation_mode", { mode });
}

export async function addCreator(email: string): Promise<Result> {
  return call("install_add_creator", { email: String(email ?? "") });
}

export async function removeCreator(email: string): Promise<Result> {
  return call("install_remove_creator", { email: String(email ?? "") });
}

/**
 * Makes a workspace the public demo, or stops it (migration 0057). The database accepts only a
 * workspace of sample data, where nobody who can sign in has a real address (docs/setup/DEMO.md).
 */
export async function setPublicDemo(workspaceId: string, enabled: boolean): Promise<Result> {
  return call("install_set_public_demo", { ws: String(workspaceId ?? ""), enabled: enabled === true });
}

/**
 * Creates a workspace for someone and, when the installation can send email, emails them the
 * invitation (the database function has checked that the caller is an installation admin).
 */
export async function createWorkspaceFor(input: {
  name: string;
  slug: string;
  ownerEmail: string;
  ownerName: string;
}): Promise<Result<{ invitation: InvitationOutcome }>> {
  const db = await createServerSupabase();
  const slug = String(input?.slug ?? "").trim().toLowerCase();
  const { data: workspaceId, error } = await db.rpc("install_create_workspace", {
    name: String(input?.name ?? "").trim(),
    slug,
    owner_email: String(input?.ownerEmail ?? ""),
    owner_name: String(input?.ownerName ?? ""),
  });
  if (error) {
    if (["42501", "22023", "23505", "P0001"].includes(error.code ?? "")) return fail(error.message);
    console.error("Installation action failed", error.code, error.message);
    return fail("Could not save the change. Try again.");
  }
  const service = createServiceSupabase();
  const [{ data: owner }, { data: workspace }, { data: user }] = await Promise.all([
    service.from("members").select("id").eq("workspace_id", workspaceId as string).eq("role", "owner").is("user_id", null).limit(1).maybeSingle(),
    service.from("workspaces").select("name, slug").eq("id", workspaceId as string).maybeSingle(),
    db.auth.getUser(),
  ]);
  const meta = (user.user?.user_metadata ?? {}) as { full_name?: string; name?: string };
  const invitation: InvitationOutcome = owner && workspace
    ? await deliverInvitation({
        workspaceId: workspaceId as string,
        slug: String(workspace.slug),
        workspaceName: String(workspace.name),
        memberId: String(owner.id),
        sentBy: null,
        inviterName: meta.full_name || meta.name || "",
        inviterEmail: user.user?.email ?? null,
        installationAdmin: true,
      })
    : { status: "failed", error: "The workspace was created, but its owner could not be read to send the invitation.", link: await workspaceInvitationLink(slug) };
  refresh();
  return { ok: true, invitation };
}
