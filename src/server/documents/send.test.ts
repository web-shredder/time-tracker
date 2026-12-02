import { beforeEach, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { dryRunOutbox } from "@/server/email/send";
import { documentHtml, sendDocument, templateValues } from "./send";
import type { DocumentPayload } from "./payload";

// Sending in dry-run mode only (EMAIL_DRY_RUN=1 semantics through the config): nothing reaches a
// provider, and the outbox shows what would have gone.

const payload: DocumentPayload = {
  kind: "invoice", id: "inv", number: "1042", purchase_order: "", subject: "", notes: "", issue_date: "2026-11-01",
  due_date: "2026-12-01", currency: "USD", tax_percent: null, tax2_percent: null, discount_percent: null,
  subtotal_cents: 150_000, discount_cents: 0, tax_cents: 0, tax2_cents: 0, total_cents: 150_000, paid_cents: 0, due_cents: 150_000,
  state: "draft", sent_at: null, token: "a".repeat(64), lines: [],
  workspace: { id: "w", name: "Studio <b>Bold</b>", logo_path: null }, settings: null, client: { id: "c", name: "Client & Co", logo_path: null },
};

function fakes(refusal: string | null = null) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const client = (role: string) =>
    ({
      rpc: async (fn: string, args: Record<string, unknown>) => {
        calls.push({ fn: `${role}:${fn}`, args });
        if (fn === "reserve_document_send" || fn === "reserve_document_send_job") return { data: [{ id: refusal ? null : "msg-1", refusal }], error: null };
        if (fn === "document_payload") return { data: payload, error: null };
        return { data: null, error: null };
      },
    }) as unknown as SupabaseClient;
  return { calls, user: client("user"), service: client("service") };
}

const config = { apiKey: "k", from: "Studio <billing@example.com>", replyTo: null, dryRun: true };

describe("sending documents (dry run)", () => {
  beforeEach(() => {
    dryRunOutbox.length = 0;
  });

  it("reserves through the person's client, sends one message per recipient with the PDF, and records the result", async () => {
    const f = fakes();
    const out = await sendDocument(
      {
        kind: "invoice", id: "inv", messageKind: "send",
        recipients: [{ email: "pat@example.com", name: "Pat" }, { email: "lee@example.com", typed: true }],
        subject: "Invoice {number}\nfrom {workspace}", body: "Hello {client},\n<script>x</script>\n{link}", attachPdf: true, copyTo: "me@example.com",
      },
      { userDb: f.user, service: f.service, origin: "https://app.example.com", renderPdf: async () => new Uint8Array([1, 2, 3]), config },
    );
    expect(out).toEqual({ ok: true, sent: 3, failed: 0, dryRun: true });
    expect(f.calls[0].fn).toBe("user:reserve_document_send");
    expect(f.calls[0].args.p_send_me_a_copy).toBe(true);
    expect(f.calls.at(-1)).toEqual({ fn: "service:finish_document_send", args: { p_message: "msg-1", p_status: "sent", p_error: null } });
    expect(dryRunOutbox.map((m) => m.to)).toEqual(["pat@example.com", "lee@example.com", "me@example.com"]);
    const m = dryRunOutbox[0];
    expect(m.subject).toBe("Invoice 1042 from Studio <b>Bold</b>");
    expect(m.text).toContain(`https://app.example.com/invoice/${"a".repeat(64)}`);
    expect(m.html).not.toContain("<script>");
    expect(m.html).toContain("&lt;script&gt;");
    expect(m.attachments).toEqual([{ filename: "Invoice-1042.pdf", bytes: 3 }]);
  });

  it("stops on a refusal from the database and sends nothing", async () => {
    const f = fakes("workspace");
    const out = await sendDocument(
      { kind: "invoice", id: "inv", messageKind: "send", recipients: [{ email: "pat@example.com" }], subject: "s", body: "b", attachPdf: false, copyTo: null },
      { userDb: f.user, service: f.service, origin: "https://app.example.com", renderPdf: async () => new Uint8Array(), config },
    );
    expect(out.ok).toBe(false);
    expect(dryRunOutbox).toHaveLength(0);
  });

  it("refuses without a provider, and the job reserves through the service function", async () => {
    const f = fakes();
    expect(
      (await sendDocument({ kind: "invoice", id: "inv", messageKind: "reminder", recipients: [{ email: "pat@example.com" }], subject: "s", body: "b", attachPdf: false, copyTo: null }, { userDb: null, service: f.service, origin: "https://x", renderPdf: async () => new Uint8Array(), config: null })).ok,
    ).toBe(false);
    await sendDocument({ kind: "invoice", id: "inv", messageKind: "reminder", recipients: [{ email: "pat@example.com" }], subject: "s", body: "b", attachPdf: false, copyTo: null }, { userDb: null, service: f.service, origin: "https://x", renderPdf: async () => new Uint8Array(), config });
    expect(f.calls[0].fn).toBe("service:reserve_document_send_job");
  });

  it("builds the link from the given origin and escapes the HTML", () => {
    const v = templateValues(payload, "https://app.example.com/");
    expect(v.link).toBe(`https://app.example.com/invoice/${"a".repeat(64)}`);
    expect(v.amount).toBe("$1,500.00");
    expect(documentHtml(`See ${v.link}\n"quoted" & <tag>`, v.link)).toContain("&quot;quoted&quot; &amp; &lt;tag&gt;");
  });
});
