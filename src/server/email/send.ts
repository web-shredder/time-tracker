// One email through Resend's HTTP API (POST https://api.resend.com/emails) with fetch, no SDK.
// The notices, invitation and reminder emails all go through sendEmail, so the dry run, the
// idempotency key and the reading of rate limits and quotas are the same for each.
//
// EMAIL_DRY_RUN=1 (server environment only; there is no NEXT_PUBLIC_ name, so no browser can set
// it) makes sendEmail record the message in dryRunOutbox and the server log and return without
// calling the provider. The result is { sent: true } with a message id that starts "dry-run-", so
// the delivery records read as they would after a real send. It is off unless the variable is
// exactly "1". Use it for browser checks on a development server that has a real RESEND_API_KEY.
//
// No "server-only" import, so the scripts and tests can run it under plain tsx.

import { emailSender } from "@/brand/config";

export const RESEND_URL = "https://api.resend.com/emails";

export type EmailConfig = {
  apiKey: string;
  from: string;
  replyTo: string | null;
  /** EMAIL_DRY_RUN=1: record the message and send nothing. */
  dryRun?: boolean;
};

export type SendResult =
  | { sent: true; messageId: string }
  | {
      sent: false;
      reason: "no_provider" | "no_address" | "rate_limited" | "quota" | "failed";
      /** True when a later attempt may pass. */
      retry: boolean;
      detail?: string;
    };

export type OutgoingEmail = {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Resend keeps a key for 24 hours and sends one message per key. */
  idempotencyKey: string;
  /** Files sent with the message, such as an invoice PDF. A dry run records their names and sizes only. */
  attachments?: { filename: string; content: Uint8Array; contentType?: string }[];
};

/** The provider settings, or null when RESEND_API_KEY or the sender (BRAND_EMAIL_FROM) is not set. */
export function emailConfig(env: Record<string, string | undefined> = process.env): EmailConfig | null {
  const apiKey = env.RESEND_API_KEY?.trim();
  const { from, replyTo } = emailSender(env);
  if (!apiKey || !from) return null;
  return env.EMAIL_DRY_RUN?.trim() === "1" ? { apiKey, from, replyTo, dryRun: true } : { apiKey, from, replyTo };
}

/** True when an email provider is configured. */
export function emailProviderConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return emailConfig(env) !== null;
}

/** Messages a dry run would have sent, newest last, in this server process (at most 50). */
export const dryRunOutbox: (Omit<OutgoingEmail, "attachments"> & { from: string; at: string; attachments?: { filename: string; bytes: number }[] })[] = [];

let dryRunCount = 0;

/** Sends one message. Without a provider it sends nothing; in a dry run it records the message. */
export async function sendEmail(message: OutgoingEmail, opts: { config?: EmailConfig | null; fetch?: typeof fetch } = {}): Promise<SendResult> {
  const config = opts.config === undefined ? emailConfig() : opts.config;
  if (!config) return { sent: false, reason: "no_provider", retry: false };
  if (!message.to || !message.to.includes("@")) return { sent: false, reason: "no_address", retry: false };

  if (config.dryRun) {
    const { attachments, ...rest } = message;
    dryRunOutbox.push({
      ...rest,
      from: config.from,
      at: new Date().toISOString(),
      ...(attachments ? { attachments: attachments.map((a) => ({ filename: a.filename, bytes: a.content.length })) } : {}),
    });
    if (dryRunOutbox.length > 50) dryRunOutbox.shift();
    dryRunCount += 1;
    console.info(`Email dry run (EMAIL_DRY_RUN=1), not sent: to ${message.to}, subject "${message.subject}"`);
    return { sent: true, messageId: `dry-run-${Date.now()}-${dryRunCount}` };
  }

  const doFetch = opts.fetch ?? fetch;
  let res: Response;
  try {
    res = await doFetch(RESEND_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": message.idempotencyKey,
      },
      body: JSON.stringify({
        from: config.from,
        to: [message.to],
        ...(config.replyTo ? { reply_to: config.replyTo } : {}),
        subject: message.subject,
        text: message.text,
        html: message.html,
        ...(message.attachments?.length
          ? {
              attachments: message.attachments.map((a) => ({
                filename: a.filename,
                content: Buffer.from(a.content).toString("base64"),
                ...(a.contentType ? { content_type: a.contentType } : {}),
              })),
            }
          : {}),
      }),
    });
  } catch (e) {
    return { sent: false, reason: "failed", retry: true, detail: `Network error: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300) };
  }
  let body: { id?: string; name?: string; message?: string } = {};
  try {
    body = (await res.json()) as typeof body;
  } catch {
    body = {};
  }
  if (res.ok && body.id) return { sent: true, messageId: body.id };
  const detail = `${res.status} ${body.name ?? ""} ${body.message ?? ""}`.trim().slice(0, 300);
  if (res.status === 429) {
    const quota = body.name === "daily_quota_exceeded" || body.name === "monthly_quota_exceeded";
    return { sent: false, reason: quota ? "quota" : "rate_limited", retry: true, detail };
  }
  // A server error at the provider may pass; anything else (bad request, bad key) will not.
  return { sent: false, reason: "failed", retry: res.status >= 500, detail };
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * A plain HTML body: one paragraph per line of text, one link, then the lines after it. No
 * images, no styles beyond the font.
 */
export function plainHtml(paragraphs: string[], link: { href: string; label: string } | null, after: string[] = []): string {
  const p = (l: string) => `<p style="margin:0 0 12px">${escapeHtml(l)}</p>`;
  const a = link ? `<p style="margin:4px 0 16px"><a href="${escapeHtml(link.href)}" style="color:#1f201b">${escapeHtml(link.label)}</a></p>` : "";
  return `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:20px;color:#1f201b">${paragraphs.map(p).join("")}${a}${after.map(p).join("")}</body></html>`;
}
