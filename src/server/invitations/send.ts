// Sends one invitation email and records it in invitation_sends (migrations 0043 and 0045). The
// callers are inviteMember and resendInvitation (owner and admin, src/server/members.ts) and the
// Installation page's createWorkspaceFor; each has checked the caller's right to invite before it
// calls here, and passes a store backed by the service-role client.
//
// Rules, in order:
// - only a person who has not signed in, is not archived or removed, gets one;
// - nothing is sent or recorded when the installation has no email provider ("no_provider");
// - the database reserves the send or refuses it in one locked step (reserve_invitation_send):
//   only on an installation where workspace creation is by invitation, or a workspace with an
//   owner on the allowed creators list, or from an installation admin ("link_only" otherwise);
//   at most one per invited person per 10 minutes, 20 per workspace, 30 per inviting person and
//   300 per installation (INVITATION_EMAILS_PER_DAY) in 24 hours;
// - the reserved row carries an idempotency key for the person and the 10-minute window, so a
//   retried request inside the window cannot send twice.
// The email's subject has no text the inviter chose (./email.ts).
//
// No "server-only" import, so the tests run it with an in-memory store, an injected fetch and a
// fixed clock.

import type { SupabaseClient } from "@supabase/supabase-js";
import { emailConfig, sendEmail, type EmailConfig } from "@/server/email/send";
import { invitationEmail, invitationLink } from "./email";

export const PERSON_WINDOW_MINUTES = 10;
export const WORKSPACE_DAILY_LIMIT = 20;
export const INVITER_DAILY_LIMIT = 30;
export const INSTALLATION_DAILY_LIMIT = 300;

/** The installation's daily cap: INVITATION_EMAILS_PER_DAY, else 300. */
export function installationLimit(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.INVITATION_EMAILS_PER_DAY);
  return Number.isInteger(n) && n >= 0 ? n : INSTALLATION_DAILY_LIMIT;
}

export type InvitationStatus = "sending" | "sent" | "failed" | "rate_limited" | "quota" | "no_provider";

export type Refusal = "not_allowed" | "person" | "workspace" | "inviter" | "installation";

export type Reservation = {
  workspaceId: string;
  memberId: string;
  email: string;
  sentBy: string | null;
  sentByEmail: string | null;
  idempotencyKey: string;
  installationAdmin: boolean;
  limits: { personMinutes: number; workspace: number; inviter: number; installation: number };
};

export type InvitationStore = {
  member(workspaceId: string, memberId: string): Promise<{ email: string; name: string; signedIn: boolean; archived: boolean } | null>;
  /**
   * Checks every limit and records a 'sending' row in one step (public.reserve_invitation_send,
   * migration 0045): the row's id, or why not.
   */
  reserve(r: Reservation): Promise<{ id: string } | { refusal: Refusal }>;
  update(id: string, patch: { status: InvitationStatus; messageId: string | null; error: string | null }): Promise<void>;
};

export type InvitationRequest = {
  workspaceId: string;
  slug: string;
  workspaceName: string;
  memberId: string;
  /** The inviting member's id, or null for an installation admin. */
  sentBy: string | null;
  inviterName: string;
  /** The inviting person's sign-in address, shown in the email and counted per inviter. */
  inviterEmail: string | null;
  /** The sender is an installation admin creating a workspace for someone. */
  installationAdmin?: boolean;
  productName: string;
  /** The trusted public origin for the link (src/server/email/origin.ts). */
  origin: string;
};

export type InvitationOutcome =
  | { status: "sent"; at: string; link: string }
  /** No email provider: nothing was sent; give the person the link. */
  | { status: "no_provider"; link: string }
  /** This workspace sends invitations as a link only (open workspace creation): nothing was sent. */
  | { status: "link_only"; link: string }
  /** Not sent by rule (signed in, a limit); error says why in one sentence. */
  | { status: "refused"; error: string; link: string | null }
  /** The provider refused or could not be reached, or no trusted origin is set. */
  | { status: "failed"; error: string; link: string | null };

const REFUSALS: Record<Exclude<Refusal, "not_allowed">, (email: string) => string> = {
  person: (email) => `An invitation went to ${email} in the last ${PERSON_WINDOW_MINUTES} minutes. Try again later, or copy the link.`,
  workspace: () => `This workspace sent ${WORKSPACE_DAILY_LIMIT} invitation emails in the last 24 hours. Copy the link instead, or try again tomorrow.`,
  inviter: () => `You sent ${INVITER_DAILY_LIMIT} invitation emails in the last 24 hours. Copy the link instead, or try again tomorrow.`,
  installation: () => "This app reached its daily limit of invitation emails. Copy the link instead, or try again tomorrow.",
};

export async function sendInvitation(
  store: InvitationStore,
  req: InvitationRequest,
  opts: { config?: EmailConfig | null; fetch?: typeof fetch; now?: () => Date; env?: Record<string, string | undefined> } = {},
): Promise<InvitationOutcome> {
  const link = invitationLink(req.origin, req.slug);
  const now = (opts.now ?? (() => new Date()))();
  const member = await store.member(req.workspaceId, req.memberId);
  if (!member) return { status: "refused", error: "That person is not in this workspace.", link };
  if (member.signedIn) return { status: "refused", error: `${member.name || member.email} has already signed in.`, link };
  if (member.archived) return { status: "refused", error: `${member.name || member.email} is archived. Restore them first.`, link };

  const config = opts.config === undefined ? emailConfig() : opts.config;
  if (!config) return { status: "no_provider", link };

  const window = Math.floor(now.getTime() / (PERSON_WINDOW_MINUTES * 60_000));
  const idempotencyKey = `invite-${req.memberId}-${window}`;
  const reserved = await store.reserve({
    workspaceId: req.workspaceId,
    memberId: req.memberId,
    email: member.email,
    sentBy: req.sentBy,
    sentByEmail: req.inviterEmail,
    idempotencyKey,
    installationAdmin: req.installationAdmin === true,
    limits: { personMinutes: PERSON_WINDOW_MINUTES, workspace: WORKSPACE_DAILY_LIMIT, inviter: INVITER_DAILY_LIMIT, installation: installationLimit(opts.env) },
  });
  if ("refusal" in reserved) {
    if (reserved.refusal === "not_allowed") return { status: "link_only", link };
    return { status: "refused", error: REFUSALS[reserved.refusal](member.email), link };
  }

  const at = now.toISOString();
  const mail = invitationEmail({
    inviterName: req.inviterName,
    inviterEmail: req.inviterEmail,
    workspaceName: req.workspaceName,
    productName: req.productName,
    email: member.email,
    link,
  });
  const result = await sendEmail({ to: member.email, ...mail, idempotencyKey }, { config, fetch: opts.fetch });
  if (result.sent) {
    await store.update(reserved.id, { status: "sent", messageId: result.messageId, error: null });
    return { status: "sent", at, link };
  }
  const status: InvitationStatus = result.reason === "quota" ? "quota" : result.reason === "rate_limited" ? "rate_limited" : "failed";
  await store.update(reserved.id, { status, messageId: null, error: (result.detail ?? result.reason).slice(0, 500) });
  const error =
    status === "quota"
      ? "The email service's sending limit for today is used up. Copy the link instead."
      : status === "rate_limited"
        ? "The email service is busy. Try again in a minute, or copy the link."
        : "The email could not be sent. Copy the link instead.";
  return { status: "failed", error, link };
}

/** The store on the service-role client. Use only after the caller's right to invite is checked. */
export function supabaseInvitationStore(db: SupabaseClient): InvitationStore {
  return {
    async member(workspaceId, memberId) {
      const { data, error } = await db
        .from("members")
        .select("email, name, user_id, archived_at, removed_at")
        .eq("workspace_id", workspaceId)
        .eq("id", memberId)
        .maybeSingle();
      if (error) throw new Error(`Could not read the person: ${error.message}`);
      if (!data) return null;
      return {
        email: String(data.email),
        name: String(data.name ?? ""),
        signedIn: data.user_id !== null,
        archived: data.archived_at !== null || data.removed_at !== null,
      };
    },
    async reserve(r) {
      const { data, error } = await db.rpc("reserve_invitation_send", {
        p_ws: r.workspaceId,
        p_member: r.memberId,
        p_email: r.email,
        p_sent_by: r.sentBy,
        p_sent_by_email: r.sentByEmail,
        p_key: r.idempotencyKey,
        p_installation_admin: r.installationAdmin,
        p_person_minutes: r.limits.personMinutes,
        p_workspace_limit: r.limits.workspace,
        p_inviter_limit: r.limits.inviter,
        p_install_limit: r.limits.installation,
      });
      if (error) throw new Error(`Could not reserve the invitation: ${error.message}`);
      const row = (data as { id: string | null; refusal: string | null }[] | null)?.[0];
      if (row?.id) return { id: row.id };
      return { refusal: (row?.refusal ?? "installation") as Refusal };
    },
    async update(id, patch) {
      const { error } = await db.from("invitation_sends").update({ status: patch.status, message_id: patch.messageId, error: patch.error }).eq("id", id);
      if (error) throw new Error(`Could not record the invitation result: ${error.message}`);
    },
  };
}

/** One sentence for a screen when no email went out: why, and what to do. */
export function invitationNote(inv: InvitationOutcome): string {
  switch (inv.status) {
    case "sent":
      return "";
    case "no_provider":
      return "This app does not send email, so send them this link.";
    case "link_only":
      return "This app sends invitation emails only for workspaces created by invitation, so send them this link.";
    default:
      return inv.error;
  }
}
