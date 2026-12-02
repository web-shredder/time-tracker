import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addMonths } from "@/domain/reports/dates";
import { nextScheduleDate, type Frequency } from "@/domain/invoices/dates";
import { todayIn } from "@/domain/week";
import { billingDbMessage, type BillingCtx, type Res } from "./context";
import { createInvoice, createRetainerInvoice, getInvoice, isIsoDate, isUuid } from "./invoices";
import { loadBillingSettings } from "./settings";
import { sendDocument } from "@/server/documents/send";

// Recurring invoices. A schedule makes a draft on its next date: for a retainer, the monthly fee of
// the month of that date (the default); otherwise a copy of a template invoice's lines. It sends
// the invoice only when auto_send is on (off by default), and then only to the client's saved
// contacts named on the schedule. The daily job (/api/cron/invoices) runs it in each workspace's
// time zone and skips workspaces with Invoices off.

export type RecurringRow = {
  id: string;
  client_id: string;
  mode: "retainer" | "copy";
  project_id: string | null;
  template_invoice_id: string | null;
  frequency: Frequency;
  every_weeks: number | null;
  anchor_on: string;
  next_on: string;
  ends_on: string | null;
  auto_send: boolean;
  recipients: { name?: string; email: string }[];
  active: boolean;
  last_run_on: string | null;
  last_invoice_id: string | null;
  last_error: string | null;
};

const COLS = "id, client_id, mode, project_id, template_invoice_id, frequency, every_weeks, anchor_on, next_on, ends_on, auto_send, recipients, active, last_run_on, last_invoice_id, last_error";
const fail = (error: string) => ({ ok: false as const, error });

export async function listRecurring(c: BillingCtx): Promise<RecurringRow[]> {
  const { data } = await c.db.from("recurring_invoices").select(COLS).eq("workspace_id", c.workspaceId).order("next_on");
  return (data ?? []) as RecurringRow[];
}

export type RecurringInput = {
  clientId: string;
  mode: "retainer" | "copy";
  projectId?: string | null;
  templateInvoiceId?: string | null;
  frequency: Frequency;
  everyWeeks?: number | null;
  anchorOn: string;
  endsOn?: string | null;
  autoSend: boolean;
  recipients: string[];
};

async function checkInput(c: BillingCtx, i: RecurringInput): Promise<string | null> {
  if (!isUuid(i.clientId)) return "Choose a client.";
  if (i.mode === "retainer" && !isUuid(i.projectId)) return "Choose a retainer.";
  if (i.mode === "copy" && !isUuid(i.templateInvoiceId)) return "Choose the invoice to copy.";
  if (!["monthly", "quarterly", "yearly", "weeks"].includes(i.frequency)) return "Choose how often.";
  if (i.frequency === "weeks" && !(Number.isInteger(i.everyWeeks) && (i.everyWeeks as number) >= 1 && (i.everyWeeks as number) <= 52)) return "Enter every 1 to 52 weeks.";
  if (!isIsoDate(i.anchorOn)) return "Choose the first date.";
  if (i.endsOn && (!isIsoDate(i.endsOn) || i.endsOn < i.anchorOn)) return "Choose an end date after the first date.";
  if (i.recipients.length > 10) return "Send to at most 10 contacts.";
  if (i.autoSend && i.recipients.length === 0) return "Choose the contacts to send to, or keep it as drafts only.";
  if (i.recipients.length) {
    const { data } = await c.db.from("client_contacts").select("email").eq("client_id", i.clientId);
    const saved = new Set((data ?? []).map((r) => String(r.email).toLowerCase()));
    if (!i.recipients.every((e) => saved.has(e.toLowerCase()))) return "Recurring invoices go only to the client's saved contacts.";
  }
  return null;
}

export async function saveRecurring(c: BillingCtx, input: RecurringInput, id?: string): Promise<Res<{ id: string }>> {
  const bad = await checkInput(c, input);
  if (bad) return fail(bad);
  const row = {
    frequency: input.frequency,
    every_weeks: input.frequency === "weeks" ? input.everyWeeks : null,
    anchor_on: input.anchorOn,
    next_on: input.anchorOn,
    ends_on: input.endsOn ?? null,
    auto_send: input.autoSend,
    recipients: input.recipients.map((email) => ({ email })),
    template_invoice_id: input.mode === "copy" ? input.templateInvoiceId : null,
  };
  const q = id
    ? c.db.from("recurring_invoices").update({ ...row, updated_at: new Date().toISOString() }).eq("id", id).eq("workspace_id", c.workspaceId).select("id")
    : c.db
        .from("recurring_invoices")
        .insert({ ...row, workspace_id: c.workspaceId, client_id: input.clientId, mode: input.mode, project_id: input.mode === "retainer" ? input.projectId : null, created_by: c.memberId })
        .select("id");
  const { data, error } = await q;
  if (error) return fail(billingDbMessage(error));
  if (!data?.length) return fail("Only an owner or admin can change recurring invoices.");
  return { ok: true, id: data[0].id as string };
}

export async function setRecurringActive(c: BillingCtx, id: string, active: boolean): Promise<Res> {
  const { data, error } = await c.db.from("recurring_invoices").update({ active }).eq("id", id).eq("workspace_id", c.workspaceId).select("id");
  if (error) return fail(billingDbMessage(error));
  if (!data?.length) return fail("Only an owner or admin can change recurring invoices.");
  return { ok: true };
}

export async function deleteRecurring(c: BillingCtx, id: string): Promise<Res> {
  const { data, error } = await c.db.from("recurring_invoices").delete().eq("id", id).eq("workspace_id", c.workspaceId).select("id");
  if (error) return fail(billingDbMessage(error));
  if (!data?.length) return fail("Only an owner or admin can delete recurring invoices.");
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// The daily job
// ---------------------------------------------------------------------------------------------

export type JobLine = { workspace: string; what: string; ok: boolean; error?: string };

/** Runs due schedules, reminders and thank-you notes. service is the secret-key client. */
export async function runInvoiceJob(service: SupabaseClient, deps: { origin: string; renderPdf: Parameters<typeof sendDocument>[1]["renderPdf"]; now?: Date }): Promise<JobLine[]> {
  const lines: JobLine[] = [];
  const limit = Number(process.env.DOCUMENT_EMAILS_PER_DAY);
  await service.rpc("sync_document_send_limit", { p_limit: Number.isInteger(limit) && limit >= 0 ? limit : 300 });

  // Workspaces with Invoices on, not scheduled for deletion and not the public demo (read-only).
  const { data: workspaces, error } = await service
    .from("workspaces")
    .select("id, timezone, invoices_enabled")
    .eq("invoices_enabled", true)
    .is("deletion_due_at", null)
    .eq("public_demo", false);
  if (error) throw new Error(`workspaces: ${error.message}`);
  for (const ws of (workspaces ?? []) as { id: string; timezone: string }[]) {
    const today = todayIn(ws.timezone, deps.now);
    const ctx: BillingCtx = { db: service, workspaceId: ws.id, memberId: "", role: "owner" };
    const { data: due } = await service
      .from("recurring_invoices")
      .select(COLS)
      .eq("workspace_id", ws.id)
      .eq("active", true)
      .lte("next_on", today);
    for (const r of (due ?? []) as RecurringRow[]) {
      const runOn = r.next_on;
      let made: Res<{ id: string }>;
      if (r.mode === "retainer" && r.project_id) {
        made = await createRetainerInvoice(ctx, { projectId: r.project_id, month: runOn, includeOverage: false, issueDate: runOn }, { recurringId: r.id });
      } else if (r.template_invoice_id) {
        const t = await getInvoice(ctx, r.template_invoice_id);
        made = t.ok
          ? await createInvoice(
              ctx,
              { clientId: r.client_id, issueDate: runOn, paymentTerm: t.detail.invoice.payment_term === "custom" ? undefined : t.detail.invoice.payment_term, subject: t.detail.invoice.subject, notes: t.detail.invoice.notes, taxPercent: t.detail.invoice.tax_percent, tax2Percent: t.detail.invoice.tax2_percent, discountPercent: t.detail.invoice.discount_percent },
              t.detail.lines.map((l) => ({ categoryId: l.category_id, kind: l.kind, description: l.description, quantity: String(l.quantity), unitPriceCents: String(l.unit_price_cents), taxed: l.taxed, taxed2: l.taxed2, projectId: l.project_id ?? null, revenueMonth: l.project_id ? runOn : null })),
              { kind: "recurring", recurringId: r.id },
            )
          : t;
      } else {
        made = fail("The invoice to copy no longer exists.");
      }
      const next = nextScheduleDate(r.anchor_on, r.frequency, runOn, r.every_weeks ?? 1, r.ends_on);
      await service
        .from("recurring_invoices")
        .update({
          next_on: next ?? runOn,
          active: next !== null,
          last_run_on: today,
          last_invoice_id: made.ok ? made.id : r.last_invoice_id,
          last_error: made.ok ? null : made.error.slice(0, 500),
        })
        .eq("id", r.id);
      lines.push({ workspace: ws.id, what: "recurring", ok: made.ok, error: made.ok ? undefined : made.error });
      if (made.ok && r.auto_send) {
        // Only the addresses an owner or admin stored on the schedule; none left: the invoice stays
        // a draft and owners and admins get a notice.
        if (!r.recipients.length) {
          await service.rpc("raise_invoice_notice", { p_invoice: made.id, p_title: "Recurring invoice not sent", p_body: "The schedule has no addresses to send to. The invoice is a draft.", p_on: today });
          lines.push({ workspace: ws.id, what: "recurring send", ok: false, error: "No chosen addresses." });
        } else {
          const s = await loadBillingSettings(ctx);
          const sent = await sendDocument(
            { kind: "invoice", id: made.id, messageKind: "send", recipients: r.recipients, subject: s.invoice_email_subject, body: s.invoice_email_body, attachPdf: true, copyTo: null },
            { userDb: null, service, origin: deps.origin, renderPdf: deps.renderPdf },
          );
          if (!sent.ok) await service.rpc("raise_invoice_notice", { p_invoice: made.id, p_title: "Recurring invoice not sent", p_body: `${sent.error} The invoice is a draft.`, p_on: today });
          lines.push({ workspace: ws.id, what: "recurring send", ok: sent.ok, error: sent.ok ? undefined : sent.error });
        }
      }
    }

    // Reminders and thank-you notes: only to the addresses of the invoice's last send by an owner
    // or admin (or by its schedule); none: nothing is sent and owners and admins get a notice.
    const { data: msgs } = await service.rpc("due_invoice_messages", { p_today: today });
    for (const m of ((msgs ?? []) as { workspace_id: string; invoice_id: string; kind: "reminder" | "thank_you" }[]).filter((x) => x.workspace_id === ws.id)) {
      const s = await loadBillingSettings(ctx);
      const recipients = await jobRecipients(service, m.invoice_id, m.kind);
      const what = m.kind === "reminder" ? "Reminder" : "Thank-you note";
      if (!recipients.length) {
        await service.rpc("raise_invoice_notice", { p_invoice: m.invoice_id, p_title: `${what} not sent`, p_body: "No address an owner or admin sent this invoice to is left.", p_on: today });
        lines.push({ workspace: ws.id, what: m.kind, ok: false, error: "No chosen addresses." });
        continue;
      }
      const sent = await sendDocument(
        {
          kind: "invoice",
          id: m.invoice_id,
          messageKind: m.kind,
          recipients,
          subject: m.kind === "reminder" ? s.reminder_email_subject : s.thanks_email_subject,
          body: m.kind === "reminder" ? s.reminder_email_body : s.thanks_email_body,
          attachPdf: m.kind === "reminder",
          copyTo: null,
        },
        { userDb: null, service, origin: deps.origin, renderPdf: deps.renderPdf },
      );
      if (!sent.ok) await service.rpc("raise_invoice_notice", { p_invoice: m.invoice_id, p_title: `${what} not sent`, p_body: sent.error, p_on: today });
      lines.push({ workspace: ws.id, what: m.kind, ok: sent.ok, error: sent.ok ? undefined : sent.error });
    }
  }
  return lines;
}

/** The addresses an owner or admin chose for this invoice's automatic email (migration 0055). */
async function jobRecipients(service: SupabaseClient, invoiceId: string, kind: "reminder" | "thank_you"): Promise<{ email: string }[]> {
  const { data } = await service.rpc("invoice_chosen_recipients", { p_invoice: invoiceId, p_message_kind: kind });
  return [...new Set(((data ?? []) as string[]).filter(Boolean))].slice(0, 10).map((email) => ({ email }));
}

/** For the months view: a schedule's next few dates. */
export function upcomingDates(r: Pick<RecurringRow, "anchor_on" | "frequency" | "every_weeks" | "ends_on" | "next_on">, count = 3): string[] {
  const out: string[] = [];
  let d: string | null = r.next_on;
  for (let i = 0; i < count && d; i++) {
    out.push(d);
    d = nextScheduleDate(r.anchor_on, r.frequency, d, r.every_weeks ?? 1, r.ends_on);
  }
  return out;
}

export { addMonths };
