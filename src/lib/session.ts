import "server-only";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { cache } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { compareWorkspaces, placeOf } from "@/domain/workspaces/order";
import { demoClient } from "@/server/demo/session";
import { logoUrl } from "@/server/logos/url";
import { currentApiCaller } from "./api-caller/store";
import { demoRequestSlug } from "./demo/request";
import { createAccountSupabase, createServerSupabase } from "./supabase/server";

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
  /** The workspace's place in the person's own order (migration 0063), or null when they have set none. */
  position?: number | null;
};

export type Session = {
  userId: string;
  email: string;
  memberships: Membership[];
  /** When the person's account is scheduled for deletion (migration 0040), its due date; else null. */
  accountDeletionDueAt: string | null;
  /**
   * Set on a request for the public demo (docs/setup/DEMO.md): the session is the demo identity's,
   * limited to the demo workspace, and nothing it does is saved.
   */
  demo?: true;
};

type MemberRow = {
  id: string;
  role: Role;
  avatar_url: string | null;
  prefs: unknown;
  workspace: { id: string; slug: string; name: string; logo_path: string | null } | null;
};

/**
 * The signed-in person and their active memberships, or null when signed out. The memberships
 * are in the person's own order (src/domain/workspaces/order.ts), so the first is their default.
 * Verifies the session with the auth server (getUser), and reads once per request.
 * On a request for the public demo's pages it is the demo identity's session, limited to the demo
 * workspace; getAccountSession gives the visitor's own sign-in then.
 */
export const getSession = cache(async (): Promise<Session | null> => {
  // An /api/v2 request acts as its token's person, in the token's workspace only.
  const caller = currentApiCaller();
  if (caller) return caller.session;
  // The auth client reads the clock, so keep this read out of prerendering.
  await connection();
  const demoSlug = await demoRequestSlug();
  if (demoSlug) {
    const demo = await demoClient(demoSlug);
    if (!demo) return null;
    const memberships = (await readMemberships(demo.client, demo.identity.userId)).filter((m) => m.slug === demoSlug);
    return { userId: demo.identity.userId, email: "", memberships, accountDeletionDueAt: null, demo: true };
  }
  return readSession(await createServerSupabase());
});

/**
 * The visitor's own sign-in, also on a demo request (where getSession is the demo identity's), or
 * null when signed out. Used only to show a signed-in person the way back to their workspaces.
 */
export const getAccountSession = cache(async (): Promise<Session | null> => {
  const caller = currentApiCaller();
  if (caller) return caller.session;
  await connection();
  return readSession(await createAccountSupabase());
});

async function readSession(supabase: SupabaseClient): Promise<Session | null> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const [memberships, due] = await Promise.all([readMemberships(supabase, user.id), supabase.rpc("account_deletion_status")]);

  return {
    userId: user.id,
    email: user.email ?? "",
    memberships,
    accountDeletionDueAt: typeof due.data === "string" ? due.data : null,
  };
}

async function readMemberships(supabase: SupabaseClient, userId: string): Promise<Membership[]> {
  const { data, error } = await supabase
    .from("members")
    .select("id, role, avatar_url, prefs:member_prefs(workspace_position), workspace:workspaces!inner(id, slug, name, logo_path)")
    .eq("user_id", userId)
    .is("archived_at", null)
    .returns<MemberRow[]>();
  if (error) throw new Error(`Could not read memberships: ${error.message}`);

  return (data ?? [])
    .filter((row) => row.workspace !== null)
    .map((row) => ({
      workspaceId: row.workspace!.id,
      slug: row.workspace!.slug,
      name: row.workspace!.name,
      memberId: row.id,
      role: row.role,
      logoUrl: logoUrl(row.workspace!.logo_path),
      avatarUrl: row.avatar_url ?? null,
      position: placeOf(row.prefs),
    }))
    .sort(compareWorkspaces);
}

/**
 * The person's membership in the workspace with this slug. Redirects to /sign-in when
 * signed out, and responds 404 when the workspace does not exist or the person is not an
 * active member of it.
 */
export async function requireMember(slug: string): Promise<Membership> {
  const session = await getSession();
  // A demo request whose demo is no longer on: the demo's pages are gone, not behind a sign-in.
  if (!session && (await demoRequestSlug())) notFound();
  if (!session) {
    redirect(`/sign-in?next=${encodeURIComponent(`/w/${slug}/time`)}`);
  }
  // A person whose account is scheduled for deletion first decides on /account: cancel or keep it.
  if (session.accountDeletionDueAt) redirect("/account");
  const membership = session.memberships.find((m) => m.slug === slug);
  if (!membership) notFound();
  return membership;
}
