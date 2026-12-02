// Sending an invoice or estimate by email, and the reminders and thank-you notes of the daily job.
//
// Rules, in order:
// - the database reserves the send in one locked step: public.reserve_document_send for a person
//   (an owner or admin; each recipient a saved contact of the client or an address they typed),
//   reserve_document_send_job for the daily job (each recipient among the addresses an owner or
//   admin chose: the schedule's, or the invoice's last send by an owner or admin, migration
//   0055); both check the module, the document's state and the daily limits;
// - the link in the email is built from the trusted origin (APP_URL or the production domain,
//   never a request's Host header in production; src/server/email/origin.ts) and the document's
//   random token;
// - the subject and body are plain text from the workspace's templates; the HTML version escapes
//   every character, so nothing typed becomes markup;
// - the PDF is attached when asked; one message goes to each recipient;
// - nothing goes out without a provider, and EMAIL_DRY_RUN=1 records instead of sending.
//
// No "server-only" import, so tests run it with fakes.

import type { SupabaseClient } from "@supabase/supabase-js";
import { fillTemplate, longDate, type TemplateValues } from "@/domain/invoices/templates";
import { formatCurrency } from "@/domain/invoices/totals";
import { emailConfig, escapeHtml, sendEmail, type EmailConfig } from "@/server/email/send";
import { pdfFileName, type DocumentPayload } from "./payload";

export type Recipient = { name?: string; email: string; typed?: boolean };

export type SendRequest = {
  kind: "invoice" | "estimate";
  id: string;
  messageKind: "send" | "reminder" | "thank_you";
  recipients: Recipient[];
  subject: string;
  body: string;
  attachPdf: boolean;
  /** The sender's own address for a copy, or null. */
  copyTo: string | null;
};

export type SendDeps = {
  /** The caller's client (a person) or null for the job. */
  userDb: SupabaseClient | null;
  /** The secret-key client: payload, finishing the record. */
  service: SupabaseClient;
  origin: string;
  /** Renders the PDF; injected so tests need no fonts. */
  renderPdf: (d: DocumentPayload) => Promise<Uint8Array>;
  config?: EmailConfig | null;
  fetch?: typeof fetch;
};

export type SendOutcome = { ok: true; sent: number; failed: number; dryRun: boolean } | { ok: false; error: string };

const REFUSALS: Record<string, string> = {
  missing: "That document no longer exists. Reload the page.",
  state: "This document cannot be sent that way in its current state.",
  recipients: "Send to the client's saved contacts or addresses you type, at most 10.",
  text: "Enter a subject under 200 characters and a message under 5,000 characters.",
  workspace: "This workspace reached its daily limit of document emails. Try again tomorrow, or raise the limit in Settings.",
  installation: "This app reached its daily limit of document emails. Try again tomorrow.",
  module_off: "This module is off in the workspace.",
  not_chosen: "An automatic email goes only to addresses an owner or admin chose.",
};

export function publicPath(kind: "invoice" | "estimate", token: string): string {
  return `/${kind}/${token}`;
}

export function templateValues(d: DocumentPayload, origin: string): TemplateValues {
  return {
    number: d.number,
    amount: formatCurrency(d.total_cents, d.currency),
    dueAmount: formatCurrency(d.due_cents ?? d.total_cents, d.currency),
    dueDate: longDate(d.due_date ?? null),
    issueDate: longDate(d.issue_date),
    client: d.client.name,
    workspace: d.workspace.name,
    link: `${origin.replace(/\/+$/, "")}${publicPath(d.kind, d.token)}`,
  };
}

/** The HTML body: each line of the plain text, escaped, with the document link as the only link. */
export function documentHtml(text: string, link: string): string {
  const lines = text.split(/\r?\n/);
  const body = lines
    .map((l) => {
      const safe = escapeHtml(l);
      const withLink = l.includes(link) ? safe.split(escapeHtml(link)).join(`<a href="${escapeHtml(link)}" style="color:#1f201b">${escapeHtml(link)}</a>`) : safe;
      return withLink === "" ? `<div style="height:12px"></div>` : `<p style="margin:0 0 4px">${withLink}</p>`;
    })
    .join("");
  return `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:20px;color:#1f201b">${body}</body></html>`;
}

export async function sendDocument(req: SendRequest, deps: SendDeps): Promise<SendOutcome> {
  const config = deps.config === undefined ? emailConfig() : deps.config;
  if (!config) return { ok: false, error: "Email is not set up on this installation. Copy the link and send it yourself." };
  const recipients = req.recipients.map((r) => ({ name: (r.name ?? "").slice(0, 120), email: r.email.trim(), ...(r.typed ? { typed: true } : {}) }));

  // Reserve: the database checks the caller, the module, the state, the recipients and the limits.
  const reserve = deps.userDb
    ? await deps.userDb.rpc("reserve_document_send", {
        p_kind: req.kind,
        p_id: req.id,
        p_message_kind: req.messageKind,
        p_recipients: recipients,
        p_subject: req.subject,
        p_body: req.body,
        p_attach_pdf: req.attachPdf,
        p_send_me_a_copy: req.copyTo !== null,
      })
    : req.kind === "invoice"
      ? await deps.service.rpc("reserve_document_send_job", {
          p_invoice: req.id,
          p_message_kind: req.messageKind,
          p_recipients: recipients,
          p_subject: req.subject,
          p_body: req.body,
        })
      : { data: [{ id: null, refusal: "missing" }], error: null };
  if (reserve.error) {
    return { ok: false, error: /Only an owner|off in this workspace/.test(reserve.error.message) ? reserve.error.message : "The email could not be prepared. Try again." };
  }
  const row = (reserve.data as { id: string | null; refusal: string | null }[] | null)?.[0];
  if (!row?.id) return { ok: false, error: REFUSALS[row?.refusal ?? "missing"] ?? REFUSALS.missing };
  const messageId = row.id;

  const { data: payload, error } = await deps.service.rpc("document_payload", { p_kind: req.kind, p_id: req.id });
  if (error || !payload) {
    await deps.service.rpc("finish_document_send", { p_message: messageId, p_status: "failed", p_error: "Could not read the document." });
    return { ok: false, error: "The document could not be read. Try again." };
  }
  const d = payload as DocumentPayload;
  const values = templateValues(d, deps.origin);
  const subject = fillTemplate(req.subject, values).replace(/[\r\n]+/g, " ").slice(0, 200);
  const text = fillTemplate(req.body, values);
  const html = documentHtml(text, values.link);
  let attachments: { filename: string; content: Uint8Array; contentType: string }[] | undefined;
  if (req.attachPdf) {
    try {
      attachments = [{ filename: pdfFileName(d), content: await deps.renderPdf(d), contentType: "application/pdf" }];
    } catch (e) {
      await deps.service.rpc("finish_document_send", { p_message: messageId, p_status: "failed", p_error: "The PDF could not be made." });
      console.error("Document PDF failed", e instanceof Error ? e.message : e);
      return { ok: false, error: "The PDF could not be made. Try again, or send without it." };
    }
  }

  const to = [...recipients.map((r) => r.email), ...(req.copyTo ? [req.copyTo] : [])];
  let sent = 0;
  let failed = 0;
  let lastError = "";
  for (const [i, address] of to.entries()) {
    const result = await sendEmail(
      { to: address, subject, text, html, idempotencyKey: `doc-${messageId}-${i}`, attachments },
      { config, fetch: deps.fetch },
    );
    if (result.sent) sent++;
    else {
      failed++;
      lastError = (result.detail ?? result.reason).slice(0, 300);
    }
  }
  const status = failed === 0 ? "sent" : sent === 0 ? "failed" : "partial";
  await deps.service.rpc("finish_document_send", { p_message: messageId, p_status: status, p_error: failed ? lastError : null });
  if (sent === 0) return { ok: false, error: "The email could not be sent. Copy the link instead, or try again." };
  return { ok: true, sent, failed, dryRun: config.dryRun === true };
}
