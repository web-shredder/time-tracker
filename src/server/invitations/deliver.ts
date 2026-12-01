import "server-only";
import { headers } from "next/headers";
import { brand } from "@/brand/config";
import { NO_ORIGIN_ERROR, trustedOrigin } from "@/server/email/origin";
import { emailProviderConfigured } from "@/server/email/send";
import { createServiceSupabase } from "@/lib/supabase/service";
import { invitationLink } from "./email";
import { sendInvitation, supabaseInvitationStore, type InvitationOutcome } from "./send";

/**
 * The trusted origin for links in emails (src/server/email/origin.ts): APP_URL or the production
 * domain; the request's host only outside production. Null when none is trusted.
 */
export async function linkOrigin(): Promise<string | null> {
  if (process.env.NODE_ENV === "production" || process.env.APP_URL?.trim() || process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim()) {
    return trustedOrigin(process.env);
  }
  const h = await headers();
  return trustedOrigin(process.env, { host: h.get("host"), proto: h.get("x-forwarded-proto") });
}

/** The sign-in link an invited person uses for this workspace, or null without a trusted origin. */
export async function workspaceInvitationLink(slug: string): Promise<string | null> {
  const origin = await linkOrigin();
  return origin ? invitationLink(origin, slug) : null;
}

/** True when this installation can send email. */
export function invitationEmailsOn(): boolean {
  return emailProviderConfigured();
}

/**
 * Sends the invitation email for one member. The caller has already checked that the signed-in
 * person may invite in this workspace (owner or admin, or an installation admin). Failures of the
 * record are reported as a failed send, never thrown, so an invite that was saved stays saved.
 */
export async function deliverInvitation(input: {
  workspaceId: string;
  slug: string;
  workspaceName: string;
  memberId: string;
  sentBy: string | null;
  inviterName: string;
  inviterEmail: string | null;
  installationAdmin?: boolean;
}): Promise<InvitationOutcome> {
  const origin = await linkOrigin();
  if (!origin) return { status: "failed", error: NO_ORIGIN_ERROR, link: null };
  try {
    return await sendInvitation(supabaseInvitationStore(createServiceSupabase()), { ...input, productName: brand.name, origin });
  } catch (e) {
    console.error("Invitation email failed", e instanceof Error ? e.message : e);
    return { status: "failed", error: "The email could not be sent. Copy the link instead.", link: invitationLink(origin, input.slug) };
  }
}
