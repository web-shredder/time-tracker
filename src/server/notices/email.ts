// Email for notices, sent through Resend's HTTP API with fetch (src/server/email/send.ts, which
// also holds the EMAIL_DRY_RUN switch). Configuration comes from the environment:
//   RESEND_API_KEY    a sending-only key
//   BRAND_EMAIL_FROM  the sender, such as "Agency time tracker <notices@example.com>" (older name: NOTICE_FROM)
//   BRAND_REPLY_TO    optional reply-to address (older name: NOTICE_REPLY_TO)
// Without both a key and a sender nothing is sent ({ sent: false, reason: "no_provider" }); there
// are no default addresses (src/brand/config.ts).
// Each request carries an Idempotency-Key built from the notice id and the recipient's member id,
// so a rerun of the daily job within Resend's 24-hour key window cannot send the same notice twice.
// The job also records the send as 'sending' before this call (migration 0032), so a send whose
// result was lost becomes 'unconfirmed' and is not retried after that window.
// A 429 (rate limit, daily or monthly quota) is returned as retry: true; the job records it as
// pending and the next daily run tries again. Tests inject fetch; they never call Resend.
//
// This module has no "server-only" import so the notices script can run it under plain tsx.

import { longDate } from "@/domain/contracts";
import { emailConfig, escapeHtml, sendEmail, type EmailConfig, type SendResult } from "@/server/email/send";

export { emailConfig, emailProviderConfigured, RESEND_URL, type EmailConfig, type SendResult } from "@/server/email/send";

export type NoticeKind =
  | "contract_notice_deadline"
  | "contract_ending"
  | "contract_expired"
  | "contract_auto_renewed"
  | "project_budget_80"
  | "project_over_budget"
  | "project_end_date";

export type NoticeEmailInput = {
  kind: NoticeKind;
  clientName: string;
  projectName: string;
  /** The notice deadline, the end date or the renewal date, by kind. */
  dueOn: string;
  endsOn: string | null;
  renewal: "auto" | "manual" | "none";
  renewalTermMonths: number | null;
  /** Absolute URL of the project's Contract tab, or of the project page for a budget notice. */
  link: string;
  /** A project budget or end date notice's title and body as the database wrote them. */
  title?: string;
  body?: string;
};

export type NoticeRecipient = { memberId: string; name: string; email: string };

/** The idempotency key for one notice and one recipient. */
export function idempotencyKey(noticeId: string, memberId: string): string {
  return `notice-${noticeId}-${memberId}`;
}

function months(n: number | null): string {
  return n === null ? "" : `${n} ${n === 1 ? "month" : "months"}`;
}

/** The subject and plain-text body for one notice. */
export function noticeEmail(n: NoticeEmailInput): { subject: string; text: string } {
  const who = `${n.clientName}, ${n.projectName}`;
  const end = n.endsOn ? longDate(n.endsOn) : "";
  const due = longDate(n.dueOn);
  let subject: string;
  let lines: string[];
  switch (n.kind) {
    case "contract_notice_deadline":
      subject = `Notice due by ${due}: ${who}`;
      lines =
        n.renewal === "auto"
          ? [
              `The contract for ${who} ends on ${end} and renews automatically for ${months(n.renewalTermMonths)} unless notice is given by ${due}.`,
              "Decide: let it renew, renegotiate, or give notice that it ends.",
            ]
          : [
              `The contract for ${who} ends on ${end}. Notice is due by ${due}.`,
              "Decide: agree on a renewal with the client, or give notice that it ends.",
            ];
      break;
    case "contract_ending":
      subject = `Contract ends on ${end}: ${who}`;
      lines =
        n.renewal === "none"
          ? [`The contract for ${who} ends on ${end} and does not renew.`, "Decide: offer a new contract, or let it end."]
          : [`The contract for ${who} ends on ${end}. No renewal is recorded.`, "Decide: record the renewal, or let it end."];
      break;
    case "contract_expired":
      subject = `Contract ended on ${end}: ${who}`;
      lines = [
        `The contract for ${who} ended on ${end}, and no later contract is recorded.`,
        "Decide: record a renewal or a new contract, or archive the project.",
      ];
      break;
    case "contract_auto_renewed":
      subject = `Contract renewed: ${who}`;
      lines = [
        `The contract for ${who} renewed automatically on ${due} for ${months(n.renewalTermMonths)}${end ? `, to ${end}` : ""}.`,
        "Nothing to decide now. The next notice deadline is on the contract.",
      ];
      break;
    case "project_budget_80":
    case "project_over_budget":
    case "project_end_date":
      subject = n.title ?? who;
      lines = [
        n.body ?? "",
        n.kind === "project_end_date"
          ? "Decide: move the end date, close the project, or agree on more work with the client."
          : "Decide: raise the hours budget with a change of scope, or plan the remaining work within it.",
      ];
      return { subject, text: [...lines, "", `Open the project: ${n.link}`, ""].join("\n") };
  }
  return { subject, text: [...lines, "", `Open the contract: ${n.link}`, ""].join("\n") };
}

/** A plain HTML version of the text: one paragraph per line and the link as a link. No images. */
export function noticeHtml(n: NoticeEmailInput): string {
  const { text } = noticeEmail(n);
  const paragraphs = text
    .split("\n")
    .filter((l) => l.trim() !== "" && !l.startsWith("Open the contract: ") && !l.startsWith("Open the project: "))
    .map((l) => `<p style="margin:0 0 12px">${escapeHtml(l)}</p>`)
    .join("");
  return `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:20px;color:#1f201b">${paragraphs}<p style="margin:16px 0 0"><a href="${escapeHtml(n.link)}" style="color:#1f201b">${n.kind.startsWith("project_") ? "Open the project" : "Open the contract"}</a></p></body></html>`;
}

/** Sends one notice email to one workspace member. Without a provider it sends nothing. */
export async function sendNoticeEmail(
  recipient: NoticeRecipient,
  notice: NoticeEmailInput,
  opts: { noticeId: string; config?: EmailConfig | null; fetch?: typeof fetch } ,
): Promise<SendResult> {
  const config = opts.config === undefined ? emailConfig() : opts.config;
  const { subject, text } = noticeEmail(notice);
  return sendEmail(
    { to: recipient.email, subject, text, html: noticeHtml(notice), idempotencyKey: idempotencyKey(opts.noticeId, recipient.memberId) },
    { config, fetch: opts.fetch },
  );
}

/** Days a delivery may stay pending before it is recorded as failed. */
export const GIVE_UP_DAYS = 3;

/** What to record for one attempt, given when the first attempt was. */
export function deliveryRecord(
  result: SendResult,
  firstTryAt: string | null,
  now: Date,
): { email_status: "sent" | "pending" | "failed" | "no_provider" | "no_address"; email_message_id: string | null; email_error: string | null } {
  if (result.sent) return { email_status: "sent", email_message_id: result.messageId, email_error: null };
  if (result.reason === "no_provider" || result.reason === "no_address") {
    return { email_status: result.reason, email_message_id: null, email_error: null };
  }
  const first = firstTryAt ? new Date(firstTryAt).getTime() : now.getTime();
  const expired = now.getTime() - first >= GIVE_UP_DAYS * 86_400_000;
  if (result.retry && !expired) return { email_status: "pending", email_message_id: null, email_error: result.detail ?? result.reason };
  return {
    email_status: "failed",
    email_message_id: null,
    email_error: (expired && result.retry ? `Gave up after ${GIVE_UP_DAYS} days: ${result.detail ?? result.reason}` : (result.detail ?? result.reason)).slice(0, 500),
  };
}
