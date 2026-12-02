"use server";

import { refresh } from "next/cache";
import type { ModuleKey } from "@/domain/modules";
import type { PaymentTerm } from "@/domain/invoices/dates";
import type { ExpenseGroup, TimeGroup } from "@/domain/invoices/lines";
import { cleanRecipients } from "@/domain/invoices/templates";
import { todayIn } from "@/domain/week";
import { getSession } from "@/lib/session";
import { createServiceSupabase } from "@/lib/supabase/service";
import { context } from "@/server/act";
import { refuseDemo } from "@/server/demo/guard";
import { linkOrigin } from "@/server/invitations/deliver";
import { pdfFor } from "@/server/documents/load";
import { sendDocument } from "@/server/documents/send";
import { NO_ORIGIN_ERROR } from "@/server/email/origin";
import { loadWorkspace } from "@/server/time-data";
import { billingContext, type BillingCtx, type Res } from "./context";
import * as est from "./estimates";
import * as exp from "./expenses";
import * as inv from "./invoices";
import * as set from "./settings";
import * as rec from "./recurring";

// The server actions behind the Invoices, Estimates, Expenses and Settings screens. Each resolves
// the caller from the slug, refuses when the module is off or the role is too low, and calls the
// shared functions with the caller's own database client. Every action that writes, uploads,
// sends email or uses the secret key refuses first on a request for the public demo
// (refuseDemo); the reads (previews, links, receipts, entry marks) work there.

type Ctx = { ok: true; ctx: BillingCtx } | { ok: false; error: string };

async function admin(slug: string, module: ModuleKey | ModuleKey[]): Promise<Ctx> {
  return billingContext(slug, module, "admin");
}

async function done<T extends Res>(r: T): Promise<T> {
  if (r.ok) refresh();
  return r;
}

async function today(c: BillingCtx): Promise<string> {
  const ws = await loadWorkspace(c.db, c.workspaceId);
  return todayIn(ws.timezone);
}

// ---------------------------------------------------------------------------------------------
// Modules and settings
// ---------------------------------------------------------------------------------------------

export async function setWorkspaceModules(slug: string, patch: Partial<Record<ModuleKey, boolean>>): Promise<Res> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  return done(await set.setModules({ db: c.ctx.db, workspaceId: c.ctx.m.workspaceId, memberId: c.ctx.m.memberId, role: c.ctx.m.role }, patch));
}

export async function saveBillingSettingsAction(slug: string, patch: Partial<set.BillingSettings>): Promise<Res> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, []);
  if (!c.ok) return c;
  return done(await set.saveBillingSettings(c.ctx, patch));
}

export async function saveItemCategoryAction(slug: string, input: Parameters<typeof set.saveItemCategory>[1]) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, []);
  if (!c.ok) return c;
  return done(await set.saveItemCategory(c.ctx, input));
}

export async function saveExpenseCategoryAction(slug: string, input: Parameters<typeof set.saveExpenseCategory>[1]) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, []);
  if (!c.ok) return c;
  return done(await set.saveExpenseCategory(c.ctx, input));
}

// ---------------------------------------------------------------------------------------------
// Client contacts (no module)
// ---------------------------------------------------------------------------------------------

export async function saveClientContact(
  slug: string,
  input: { id?: string; clientId: string; name: string; email: string; title?: string; phone?: string },
): Promise<Res<{ id: string }>> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  const bad = set.contactError(input);
  if (bad) return { ok: false, error: bad };
  const row = { name: input.name.trim(), email: input.email.trim(), title: (input.title ?? "").trim(), phone: (input.phone ?? "").trim() };
  const q = input.id
    ? c.ctx.db.from("client_contacts").update(row).eq("id", input.id).eq("workspace_id", c.ctx.m.workspaceId).select("id")
    : c.ctx.db.from("client_contacts").insert({ ...row, client_id: input.clientId, workspace_id: c.ctx.m.workspaceId }).select("id");
  const { data, error } = await q;
  if (error) return { ok: false, error: error.code === "23505" ? "This client already has a contact with that email address." : "Could not save the contact. Try again." };
  if (!data?.length) return { ok: false, error: "You do not have permission to change contacts." };
  refresh();
  return { ok: true, id: data[0].id as string };
}

export async function deleteClientContact(slug: string, id: string): Promise<Res> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  const { data, error } = await c.ctx.db.from("client_contacts").delete().eq("id", id).eq("workspace_id", c.ctx.m.workspaceId).select("id");
  if (error || !data?.length) return { ok: false, error: "Could not delete the contact." };
  refresh();
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// Invoices
// ---------------------------------------------------------------------------------------------

export async function createInvoiceAction(slug: string, header: inv.InvoiceHeader, lines: inv.LineInput[] = []) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, "invoices");
  if (!c.ok) return c;
  return done(await inv.createInvoice(c.ctx, header, lines));
}

export async function updateInvoiceAction(slug: string, id: string, patch: Partial<inv.InvoiceHeader>) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, "invoices");
  if (!c.ok) return c;
  return done(await inv.updateInvoice(c.ctx, id, patch));
}

/** Saves the header and the lines together, as the editor's Save does. */
export async function saveInvoiceAction(slug: string, id: string, patch: Partial<inv.InvoiceHeader>, lines: inv.LineInput[]): Promise<Res> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, "invoices");
  if (!c.ok) return c;
  const h = await inv.updateInvoice(c.ctx, id, patch);
  if (!h.ok) return h;
  return done(await inv.saveInvoiceLines(c.ctx, id, lines));
}

export async function deleteInvoiceAction(slug: string, id: string, confirm?: string) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, "invoices");
  if (!c.ok) return c;
  return done(await inv.deleteInvoice(c.ctx, id, confirm));
}

export async function duplicateInvoiceAction(slug: string, id: string) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, "invoices");
  if (!c.ok) return c;
  return done(await inv.duplicateInvoice(c.ctx, id, await today(c.ctx)));
}

export async function invoiceStateAction(slug: string, id: string, action: "mark_sent" | "write_off" | "reopen" | "draft") {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, "invoices");
  if (!c.ok) return c;
  const r =
    action === "mark_sent" ? await inv.markInvoiceSent(c.ctx, id)
    : action === "write_off" ? await inv.writeOffInvoice(c.ctx, id)
    : action === "reopen" ? await inv.reopenInvoice(c.ctx, id)
    : await inv.returnInvoiceToDraft(c.ctx, id);
  return done(r);
}

export async function recordPaymentAction(slug: string, id: string, p: { amountCents: number; paidDate: string; note?: string }) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, "invoices");
  if (!c.ok) return c;
  return done(await inv.recordPayment(c.ctx, id, p));
}

export async function deletePaymentAction(slug: string, paymentId: string) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, "invoices");
  if (!c.ok) return c;
  return done(await inv.deletePayment(c.ctx, paymentId));
}

export async function removeEntryFromInvoiceAction(slug: string, entryId: string) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, "invoices");
  if (!c.ok) return c;
  return done(await inv.removeEntryFromInvoice(c.ctx, entryId));
}

export async function removeExpenseFromInvoiceAction(slug: string, expenseId: string) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, ["invoices", "expenses"]);
  if (!c.ok) return c;
  return done(await inv.removeExpenseFromInvoice(c.ctx, expenseId));
}

export async function previewFromTimeAction(slug: string, input: inv.FromTimeInput) {
  const c = await admin(slug, "invoices");
  if (!c.ok) return c;
  const mods = await import("./context").then((m) => m.readModules(c.ctx.db, c.ctx.workspaceId));
  return inv.previewFromTime(c.ctx, { ...input, includeExpenses: input.includeExpenses && mods.expenses });
}

export async function createFromTimeAction(slug: string, input: inv.FromTimeInput & { issueDate: string; paymentTerm?: PaymentTerm }) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, "invoices");
  if (!c.ok) return c;
  const mods = await import("./context").then((m) => m.readModules(c.ctx.db, c.ctx.workspaceId));
  return done(await inv.createFromTime(c.ctx, { ...input, includeExpenses: input.includeExpenses && mods.expenses }));
}

export async function retainerMonthAction(slug: string, projectId: string, month: string) {
  const c = await admin(slug, "invoices");
  if (!c.ok) return c;
  return inv.retainerMonth(c.ctx, projectId, month);
}

export async function createRetainerInvoiceAction(slug: string, input: { projectId: string; month: string; includeOverage: boolean; issueDate: string; paymentTerm?: PaymentTerm }) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, "invoices");
  if (!c.ok) return c;
  return done(await inv.createRetainerInvoice(c.ctx, input));
}

export async function createFixedFeeInvoiceAction(slug: string, input: Parameters<typeof inv.createFixedFeeInvoice>[1]) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, "invoices");
  if (!c.ok) return c;
  return done(await inv.createFixedFeeInvoice(c.ctx, input));
}

export async function documentLinkAction(slug: string, kind: "invoice" | "estimate", id: string): Promise<Res<{ url: string }>> {
  const c = await admin(slug, kind === "invoice" ? "invoices" : "estimates");
  if (!c.ok) return c;
  const t = await inv.documentToken(c.ctx, kind, id);
  if (!t.ok) return t;
  const origin = await linkOrigin();
  if (!origin) return { ok: false, error: NO_ORIGIN_ERROR };
  return { ok: true, url: `${origin}/${kind}/${t.token}` };
}

export async function rotateLinkAction(slug: string, kind: "invoice" | "estimate", id: string) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, kind === "invoice" ? "invoices" : "estimates");
  if (!c.ok) return c;
  return done(await inv.rotateDocumentToken(c.ctx, kind, id));
}

/**
 * Sends an invoice or estimate by email. Recipients from the client's contacts are sent as they
 * are; addresses the person typed carry typed: true, which the database accepts as the sender's
 * own choice.
 */
export async function sendDocumentAction(
  slug: string,
  input: {
    kind: "invoice" | "estimate";
    id: string;
    messageKind?: "send" | "reminder" | "thank_you";
    recipients: { name?: string; email: string; typed?: boolean }[];
    subject: string;
    body: string;
    attachPdf: boolean;
    sendMeACopy: boolean;
  },
): Promise<Res<{ sent: number; dryRun: boolean }>> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, input.kind === "invoice" ? "invoices" : "estimates");
  if (!c.ok) return c;
  const clean = cleanRecipients(input.recipients);
  if (!clean.ok) return clean;
  const typed = new Set(input.recipients.filter((r) => r.typed).map((r) => r.email.trim().toLowerCase()));
  const origin = await linkOrigin();
  if (!origin) return { ok: false, error: NO_ORIGIN_ERROR };
  const session = await getSession();
  const out = await sendDocument(
    {
      kind: input.kind,
      id: input.id,
      messageKind: input.messageKind ?? "send",
      recipients: clean.list.map((r) => ({ ...r, typed: typed.has(r.email.toLowerCase()) })),
      subject: input.subject,
      body: input.body,
      attachPdf: input.attachPdf,
      copyTo: input.sendMeACopy && session?.email ? session.email : null,
    },
    { userDb: c.ctx.db, service: createServiceSupabase(), origin, renderPdf: pdfFor },
  );
  if (!out.ok) return out;
  refresh();
  return { ok: true, sent: out.sent, dryRun: out.dryRun };
}

// ---------------------------------------------------------------------------------------------
// Estimates
// ---------------------------------------------------------------------------------------------

export async function createEstimateAction(slug: string, header: est.EstimateHeader, lines: inv.LineInput[] = []) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, "estimates");
  if (!c.ok) return c;
  return done(await est.createEstimate(c.ctx, header, lines));
}

export async function saveEstimateAction(slug: string, id: string, patch: Partial<est.EstimateHeader>, lines: inv.LineInput[]): Promise<Res> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, "estimates");
  if (!c.ok) return c;
  const h = await est.updateEstimate(c.ctx, id, patch);
  if (!h.ok) return h;
  return done(await est.saveEstimateLines(c.ctx, id, lines));
}

export async function deleteEstimateAction(slug: string, id: string) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, "estimates");
  if (!c.ok) return c;
  return done(await est.deleteEstimate(c.ctx, id));
}

export async function duplicateEstimateAction(slug: string, id: string) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, "estimates");
  if (!c.ok) return c;
  return done(await est.duplicateEstimate(c.ctx, id, await today(c.ctx)));
}

export async function estimateStateAction(slug: string, id: string, action: "mark_sent" | "accepted" | "declined" | "sent" | "draft") {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, "estimates");
  if (!c.ok) return c;
  return done(action === "mark_sent" ? await est.markEstimateSent(c.ctx, id) : await est.setEstimateState(c.ctx, id, action));
}

export async function convertEstimateAction(slug: string, id: string, opts: Parameters<typeof est.convertEstimate>[2]) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, ["estimates", "invoices"]);
  if (!c.ok) return c;
  return done(await est.convertEstimate(c.ctx, id, opts));
}

// ---------------------------------------------------------------------------------------------
// Expenses
// ---------------------------------------------------------------------------------------------

export async function createExpenseAction(slug: string, input: exp.ExpenseInput) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await billingContext(slug, "expenses");
  if (!c.ok) return c;
  return done(await exp.createExpense(c.ctx, input));
}

export async function updateExpenseAction(slug: string, id: string, input: exp.ExpenseInput) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await billingContext(slug, "expenses");
  if (!c.ok) return c;
  return done(await exp.updateExpense(c.ctx, id, input));
}

export async function deleteExpenseAction(slug: string, id: string) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await billingContext(slug, "expenses");
  if (!c.ok) return c;
  return done(await exp.deleteExpense(c.ctx, id));
}

export async function receiptUploadAction(slug: string, id: string, file: { type: string; size: number }) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await billingContext(slug, "expenses");
  if (!c.ok) return c;
  return exp.receiptUploadUrl(c.ctx, id, file);
}

export async function attachReceiptAction(slug: string, id: string, path: string, name: string) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await billingContext(slug, "expenses");
  if (!c.ok) return c;
  return done(await exp.attachReceipt(c.ctx, id, path, name));
}

export async function removeReceiptAction(slug: string, id: string) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await billingContext(slug, "expenses");
  if (!c.ok) return c;
  return done(await exp.removeReceipt(c.ctx, id));
}

export async function receiptUrlAction(slug: string, id: string) {
  const c = await billingContext(slug, "expenses");
  if (!c.ok) return c;
  return exp.receiptUrl(c.ctx, id);
}

// Kinds the CSV and grouping functions take, for the screens.
export type { ExpenseGroup, TimeGroup };

// ---------------------------------------------------------------------------------------------
// Recurring invoices
// ---------------------------------------------------------------------------------------------

export async function saveRecurringAction(slug: string, input: rec.RecurringInput, id?: string) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, "invoices");
  if (!c.ok) return c;
  return done(await rec.saveRecurring(c.ctx, input, id));
}

export async function setRecurringActiveAction(slug: string, id: string, active: boolean) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, "invoices");
  if (!c.ok) return c;
  return done(await rec.setRecurringActive(c.ctx, id, active));
}

export async function deleteRecurringAction(slug: string, id: string) {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, "invoices");
  if (!c.ok) return c;
  return done(await rec.deleteRecurring(c.ctx, id));
}

/**
 * The invoice an entry is billed on, for the entry dialog: its number, its state and, for those
 * who may open it, its id. Null when the entry is on no invoice or Invoices is off.
 */
export async function entryInvoiceMarkAction(slug: string, entryId: string): Promise<Res<{ mark: { number: string; state: string; invoiceId: string | null; canRemove: boolean } | null }>> {
  const c = await context(slug, "member");
  if (!c.ok) return c;
  const mods = await import("./context").then((m) => m.readModules(c.ctx.db, c.ctx.m.workspaceId));
  if (!mods.invoices || !inv.isUuid(entryId)) return { ok: true, mark: null };
  const { data } = await c.ctx.db.rpc("entry_invoice_marks", { p_ws: c.ctx.m.workspaceId, p_entries: [entryId] });
  const row = ((data ?? []) as { invoice_id: string | null; number: string; state: string }[])[0];
  if (!row) return { ok: true, mark: null };
  return { ok: true, mark: { number: row.number, state: row.state, invoiceId: row.invoice_id, canRemove: c.ctx.m.role === "owner" || c.ctx.m.role === "admin" } };
}

// ---------------------------------------------------------------------------------------------
// For the assistant's proposals (confirmed by the person in the panel)
// ---------------------------------------------------------------------------------------------

/** Adds the caller's own expense, finding the category by name. */
export async function addExpenseByNameAction(
  slug: string,
  input: { projectId: string; category: string; date: string; amountCents: number | null; units: number | null; notes: string },
): Promise<Res<{ id: string }>> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await billingContext(slug, "expenses");
  if (!c.ok) return c;
  const cats = (await set.listExpenseCategories(c.ctx)).filter((x) => !x.archived_at);
  const want = input.category.trim().toLowerCase();
  const cat = cats.find((x) => x.name.toLowerCase() === want) ?? (cats.filter((x) => x.name.toLowerCase().includes(want)).length === 1 ? cats.find((x) => x.name.toLowerCase().includes(want)) : undefined);
  if (!cat) return { ok: false, error: `No expense category is called "${input.category}". The categories are ${cats.map((x) => x.name).join(", ")}.` };
  if (cat.unit_name && input.units === null) return { ok: false, error: `${cat.name} counts ${cat.unit_name}s. Say how many.` };
  return done(
    await exp.createExpense(c.ctx, {
      projectId: input.projectId,
      categoryId: cat.id,
      spentDate: input.date,
      units: cat.unit_name ? input.units : null,
      amountCents: cat.unit_name ? null : input.amountCents,
      notes: input.notes,
    }),
  );
}

/**
 * A draft invoice for a client's work in a date range: billable time (and expenses, when that
 * module is on) on its hourly projects; with no hourly project, the monthly fee of its first
 * retainer for the month the range starts in. Never sends. Owner and admin.
 */
export async function draftInvoiceForClientAction(slug: string, input: { clientId: string; from: string; to: string }): Promise<Res<{ id: string; number: string }>> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await admin(slug, "invoices");
  if (!c.ok) return c;
  const mods = await import("./context").then((m) => m.readModules(c.ctx.db, c.ctx.workspaceId));
  const { data: projects } = await c.ctx.db
    .from("projects")
    .select("id, type")
    .eq("workspace_id", c.ctx.workspaceId)
    .eq("client_id", input.clientId)
    .is("archived_at", null);
  const list = (projects ?? []) as { id: string; type: string }[];
  const issueDate = await today(c.ctx);
  let made: Res<{ id: string }>;
  const hourly = list.filter((p) => p.type === "hourly").map((p) => p.id);
  const retainer = list.find((p) => p.type === "retainer");
  if (hourly.length) {
    made = await inv.createFromTime(c.ctx, { clientId: input.clientId, projectIds: hourly, from: input.from, to: input.to, timeGroup: "task", expenseGroup: "category", includeTime: true, includeExpenses: mods.expenses, issueDate });
  } else if (retainer) {
    made = await inv.createRetainerInvoice(c.ctx, { projectId: retainer.id, month: input.from, includeOverage: false, issueDate });
  } else {
    return { ok: false, error: "This client has no hourly or retainer project to invoice. Make a blank invoice on the Invoices screen." };
  }
  if (!made.ok) return made;
  refresh();
  const { data } = await c.ctx.db.from("invoices").select("number").eq("id", made.id).maybeSingle();
  return { ok: true, id: made.id, number: (data?.number as string) ?? "" };
}
