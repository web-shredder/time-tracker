import "server-only";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { cache } from "react";
import { logoUrl } from "@/server/logos/url";
import { currentApiCaller } from "./api-caller/store";
import { createServerSupabase } from "./supabase/server";

export type Role = "owner" | "admin" | "manager" | "member";

export type Membership = {
  workspaceId: string;
  slug: string;
  name: string;
  memberId: string;
  role: Role;
  /** Public URL of the workspace logo, or null. */
  logoUrl?: string | null;
  /** The person's profile photo URL from their Google account, or null. */
  avatarUrl?: string | null;
};

export type Session = {
  userId: string;
  email: string;
  memberships: Membership[];
  /** When the person's account is scheduled for deletion (migration 0040), its due date; else null. */
  accountDeletionDueAt: string | null;
};

type MemberRow = {
  id: string;
  role: Role;
  avatar_url: string | null;
  workspace: { id: string; slug: string; name: string; logo_path: string | null } | null;
};

/**
 * The signed-in person and their active memberships, or null when signed out.
 * Verifies the session with the auth server (getUser), and reads once per request.
 */
export const getSession = cache(async (): Promise<Session | null> => {
  // An /api/v2 request acts as its token's person, in the token's workspace only.
  const caller = currentApiCaller();
  if (caller) return caller.session;
  // The auth client reads the clock, so keep this read out of prerendering.
  await connection();
  const supabase = await createServerSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const [{ data, error }, due] = await Promise.all([
    supabase
      .from("members")
      .select("id, role, avatar_url, workspace:workspaces!inner(id, slug, name, logo_path)")
      .eq("user_id", user.id)
      .is("archived_at", null)
      .returns<MemberRow[]>(),
    supabase.rpc("account_deletion_status"),
  ]);
  if (error) throw new Error(`Could not read memberships: ${error.message}`);

  const memberships = (data ?? [])
    .filter((row) => row.workspace !== null)
    .map((row) => ({
      workspaceId: row.workspace!.id,
      slug: row.workspace!.slug,
      name: row.workspace!.name,
      memberId: row.id,
      role: row.role,
      logoUrl: logoUrl(row.workspace!.logo_path),
      avatarUrl: row.avatar_url ?? null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    userId: user.id,
    email: user.email ?? "",
    memberships,
    accountDeletionDueAt: typeof due.data === "string" ? due.data : null,
  };
});

/**
 * The person's membership in the workspace with this slug. Redirects to /sign-in when
 * signed out, and responds 404 when the workspace does not exist or the person is not an
 * active member of it.
 */
export async function requireMember(slug: string): Promise<Membership> {
  const session = await getSession();
  if (!session) {
    redirect(`/sign-in?next=${encodeURIComponent(`/w/${slug}/time`)}`);
  }
  // A person whose account is scheduled for deletion first decides on /account: cancel or keep it.
  if (session.accountDeletionDueAt) redirect("/account");
  const membership = session.memberships.find((m) => m.slug === slug);
  if (!membership) notFound();
  return membership;
}
