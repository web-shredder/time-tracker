import "server-only";
import { addMonths, monthEndOf } from "@/domain/reports/dates";
import { dueDateFor, monthStartOf, type PaymentTerm } from "@/domain/invoices/dates";
import {
  fixedFeeLine,
  fromTimeLines,
  retainerLines,
  type BillableEntry,
  type BillableExpense,
  type DraftLine,
  type ExpenseGroup,
  type TimeGroup,
} from "@/domain/invoices/lines";
import { lineAmount } from "@/domain/invoices/totals";
import { computeAllotments } from "@/domain/reports/retainers";
import { billingDbMessage, type BillingCtx, type Res } from "./context";
import { loadBillingSettings } from "./settings";
import { refuseDemo } from "@/server/demo/guard";

// Invoices: the functions behind the Invoices screens, the assistant and the Harvest-compatible
// API. Each takes the caller's context; row-level security and the triggers of migration 0053
// decide, and these functions check first to give plain messages.

export type InvoiceState = "draft" | "open" | "paid" | "closed";

export const INVOICE_COLUMNS =
  "id, workspace_id, client_id, number, purchase_order, subject, notes, issue_date, due_date, payment_term, currency, tax_percent, tax2_percent, discount_percent, compound_tax, subtotal_cents, discount_cents, tax_cents, tax2_cents, total_cents, paid_cents, due_cents, state, kind, period_start, period_end, estimate_id, recurring_id, sent_at, paid_at, paid_date, closed_at, first_viewed_at, last_viewed_at, view_count, reminder_days, reminder_sent_at, thank_you, thank_you_sent_at, created_by, created_at, updated_at";

export const LINE_COLUMNS =
  "id, invoice_id, position, category_id, kind, description, quantity, unit_price_cents, amount_cents, taxed, taxed2, project_id, revenue_month, source";

export type InvoiceRow = {
  id: string;
  workspace_id: string;
  client_id: string;
  number: string;
  purchase_order: string;
  subject: string;
  notes: string;
  issue_date: string;
  due_date: string;
  payment_term: PaymentTerm;
  currency: string;
  tax_percent: number | null;
  tax2_percent: number | null;
  discount_percent: number | null;
  compound_tax: boolean;
  subtotal_cents: number;
  discount_cents: number;
  tax_cents: number;
  tax2_cents: number;
  total_cents: number;
  paid_cents: number;
  due_cents: number;
  state: InvoiceState;
  kind: "free_form" | "time" | "retainer" | "fixed_fee" | "estimate" | "recurring";
  period_start: string | null;
  period_end: string | null;
  estimate_id: string | null;
  recurring_id: string | null;
  sent_at: string | null;
  paid_at: string | null;
  paid_date: string | null;
  closed_at: string | null;
  first_viewed_at: string | null;
  last_viewed_at: string | null;
  view_count: number;
  reminder_days: number | null;
  reminder_sent_at: string | null;
  thank_you: boolean;
  thank_you_sent_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type LineRow = {
  id: string;
  invoice_id?: string;
  estimate_id?: string;
  position: number;
  category_id: string | null;
  kind: string;
  description: string;
  quantity: number;
  unit_price_cents: number;
  amount_cents: number;
  taxed: boolean;
  taxed2: boolean;
  project_id?: string | null;
  revenue_month?: string | null;
  source?: string;
};

export type LineInput = {
  id?: string | null;
  categoryId?: string | null;
  kind?: string;
  description: string;
  /** Up to 4 decimals. */
  quantity: string | number;
  /** Cents with up to 2 decimals. */
  unitPriceCents: string | number;
  taxed?: boolean;
  taxed2?: boolean;
  projectId?: string | null;
  revenueMonth?: string | null;
};

export type InvoiceListItem = InvoiceRow & { client_name: string; client_logo_path: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
export const isIsoDate = (v: unknown): v is string => typeof v === "string" && DATE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

const fail = (error: string) => ({ ok: false as const, error });

function lineJson(l: LineInput, i: number) {
  if (typeof l.description !== "string" || l.description.length > 2000) throw new Error(`Line ${i + 1}: keep the description under 2,000 characters.`);
  const q = String(l.quantity).trim();
  const u = String(l.unitPriceCents).trim();
  if (!/^-?\d+(\.\d{1,4})?$/.test(q)) throw new Error(`Line ${i + 1}: enter a quantity, like 1 or 7.5.`);
  if (!/^-?\d+(\.\d{1,2})?$/.test(u)) throw new Error(`Line ${i + 1}: enter a price.`);
  lineAmount(q, u);
  return {
    id: l.id && isUuid(l.id) ? l.id : null,
    category_id: l.categoryId && isUuid(l.categoryId) ? l.categoryId : null,
    kind: (l.kind ?? "Service").slice(0, 100) || "Service",
    description: l.description,
    quantity: q,
    unit_price_cents: u,
    taxed: l.taxed === true,
    taxed2: l.taxed2 === true,
    project_id: l.projectId && isUuid(l.projectId) ? l.projectId : null,
    revenue_month: l.revenueMonth && isIsoDate(l.revenueMonth) ? monthStartOf(l.revenueMonth) : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

export type InvoiceFilter = {
  state?: InvoiceState | "overdue" | "all";
  clientId?: string;
  /** Issue date range. */
  from?: string;
  to?: string;
  /** Matches the number, subject or purchase order. */
  q?: string;
  limit?: number;
};

/** Invoices the caller may read, newest issue date first, with the client's name and logo. */
export async function listInvoices(c: BillingCtx, filter: InvoiceFilter = {}, today?: string): Promise<Res<{ invoices: InvoiceListItem[] }>> {
  let q = c.db
    .from("invoices")
    .select(`${INVOICE_COLUMNS}, client:clients!inner(name, logo_path)`)
    .eq("workspace_id", c.workspaceId)
    .order("issue_date", { ascending: false })
    .order("number", { ascending: false })
    .limit(Math.min(Math.max(filter.limit ?? 2000, 1), 5000));
  if (filter.state && filter.state !== "all" && filter.state !== "overdue") q = q.eq("state", filter.state);
  if (filter.state === "overdue") q = q.eq("state", "open").lt("due_date", today ?? new Date().toISOString().slice(0, 10));
  if (filter.clientId && isUuid(filter.clientId)) q = q.eq("client_id", filter.clientId);
  if (filter.from && isIsoDate(filter.from)) q = q.gte("issue_date", filter.from);
  if (filter.to && isIsoDate(filter.to)) q = q.lte("issue_date", filter.to);
  const { data, error } = await q;
  if (error) return fail(billingDbMessage(error));
  type Row = InvoiceRow & { client: { name: string; logo_path: string | null } };
  let rows = ((data ?? []) as unknown as Row[]).map(({ client, ...r }) => ({ ...r, client_name: client.name, client_logo_path: client.logo_path }));
  const text = filter.q?.trim().toLowerCase();
  if (text) rows = rows.filter((r) => `${r.number} ${r.subject} ${r.purchase_order} ${r.client_name}`.toLowerCase().includes(text));
  return { ok: true, invoices: rows };
}

export type InvoicePayment = { id: string; amount_cents: number; paid_date: string; note: string; recorded_by: string | null; created_at: string };
export type DocumentEvent = { id: string; event: string; member_id: string | null; detail: Record<string, unknown>; created_at: string };
export type DocumentMessage = {
  id: string;
  kind: "send" | "reminder" | "thank_you";
  recipients: { name?: string; email: string }[];
  subject: string;
  body: string;
  attach_pdf: boolean;
  send_me_a_copy: boolean;
  sent_by: string | null;
  status: "sending" | "sent" | "failed" | "partial";
  error: string | null;
  created_at: string;
};

export type InvoiceDetail = {
  invoice: InvoiceRow;
  client: { id: string; name: string; logo_path: string | null };
  lines: LineRow[];
  payments: InvoicePayment[];
  events: DocumentEvent[];
  messages: DocumentMessage[];
  /** Entries and expenses on each line, counted. */
  placed: { entries: Record<string, number>; expenses: Record<string, number> };
};

export async function getInvoice(c: BillingCtx, id: string): Promise<Res<{ detail: InvoiceDetail }>> {
  if (!isUuid(id)) return fail("That invoice no longer exists.");
  const [inv, lines, pays, events, msgs, ents, exps] = await Promise.all([
    c.db.from("invoices").select(`${INVOICE_COLUMNS}, client:clients!inner(id, name, logo_path)`).eq("id", id).eq("workspace_id", c.workspaceId).maybeSingle(),
    c.db.from("invoice_line_items").select(LINE_COLUMNS).eq("invoice_id", id).order("position").order("created_at"),
    c.db.from("invoice_payments").select("id, amount_cents, paid_date, note, recorded_by, created_at").eq("invoice_id", id).order("paid_date"),
    c.db.from("document_events").select("id, event, member_id, detail, created_at").eq("invoice_id", id).order("created_at"),
    c.db.from("document_messages").select("id, kind, recipients, subject, body, attach_pdf, send_me_a_copy, sent_by, status, error, created_at").eq("invoice_id", id).order("created_at"),
    c.db.from("invoice_time_entries").select("line_item_id").eq("invoice_id", id),
    c.db.from("expenses").select("invoice_line_item_id").eq("invoice_id", id),
  ]);
  if (inv.error) return fail(billingDbMessage(inv.error));
  if (!inv.data) return fail("That invoice no longer exists.");
  for (const r of [lines, pays, events, msgs, ents]) if (r.error) return fail(billingDbMessage(r.error));
  const { client, ...invoice } = inv.data as unknown as InvoiceRow & { client: InvoiceDetail["client"] };
  const count = (rows: Record<string, unknown>[] | null, key: string) => {
    const out: Record<string, number> = {};
    for (const r of rows ?? []) {
      const k = r[key] as string | null;
      if (k) out[k] = (out[k] ?? 0) + 1;
    }
    return out;
  };
  return {
    ok: true,
    detail: {
      invoice,
      client,
      lines: (lines.data ?? []) as LineRow[],
      payments: (pays.data ?? []) as InvoicePayment[],
      events: (events.data ?? []) as DocumentEvent[],
      messages: (msgs.data ?? []) as DocumentMessage[],
      placed: { entries: count(ents.data, "line_item_id"), expenses: count(exps.error ? [] : exps.data, "invoice_line_item_id") },
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Creating and changing
// ---------------------------------------------------------------------------------------------

export type InvoiceHeader = {
  clientId: string;
  number?: string;
  purchaseOrder?: string;
  subject?: string;
  notes?: string;
  issueDate: string;
  paymentTerm?: PaymentTerm;
  /** Used when paymentTerm is custom. */
  dueDate?: string;
  taxPercent?: number | null;
  tax2Percent?: number | null;
  discountPercent?: number | null;
  compoundTax?: boolean;
  periodStart?: string | null;
  periodEnd?: string | null;
  reminderDays?: number | null;
  thankYou?: boolean;
};

function checkPercent(p: unknown): string | null {
  if (p === null || p === undefined) return null;
  if (typeof p !== "number" || !Number.isFinite(p) || p < 0 || p > 100) return "Enter percents from 0 to 100.";
  return null;
}

function headerError(h: Partial<InvoiceHeader>, creating: boolean): string | null {
  if (creating && !isUuid(h.clientId)) return "Choose a client.";
  if (h.clientId !== undefined && !isUuid(h.clientId)) return "Choose a client.";
  if (creating && !isIsoDate(h.issueDate)) return "Choose an issue date.";
  if (h.issueDate !== undefined && !isIsoDate(h.issueDate)) return "Choose an issue date.";
  if (h.dueDate !== undefined && h.dueDate !== null && !isIsoDate(h.dueDate)) return "Choose a due date.";
  if (h.number !== undefined && (typeof h.number !== "string" || h.number.trim().length > 40)) return "Keep the number under 40 characters.";
  if (h.subject !== undefined && h.subject.length > 200) return "Keep the subject under 200 characters.";
  if (h.notes !== undefined && h.notes.length > 5000) return "Keep the notes under 5,000 characters.";
  if (h.purchaseOrder !== undefined && h.purchaseOrder.length > 100) return "Keep the purchase order under 100 characters.";
  for (const p of [h.taxPercent, h.tax2Percent, h.discountPercent]) {
    const e = checkPercent(p);
    if (e) return e;
  }
  if (h.reminderDays !== undefined && h.reminderDays !== null && !(Number.isInteger(h.reminderDays) && h.reminderDays >= 1 && h.reminderDays <= 365)) {
    return "Send reminders 1 to 365 days after the due date.";
  }
  return null;
}

/** The header as the database columns, with the due date from the payment term. */
async function headerJson(c: BillingCtx, h: InvoiceHeader) {
  const s = await loadBillingSettings(c);
  const term = h.paymentTerm ?? s.payment_term;
  return {
    client_id: h.clientId,
    number: h.number?.trim() ?? "",
    purchase_order: h.purchaseOrder ?? "",
    subject: h.subject ?? "",
    notes: h.notes ?? s.invoice_notes,
    issue_date: h.issueDate,
    payment_term: term,
    due_date: dueDateFor(h.issueDate, term, h.dueDate),
    tax_percent: h.taxPercent === undefined ? s.tax_percent : h.taxPercent,
    tax2_percent: h.tax2Percent === undefined ? s.tax2_percent : h.tax2Percent,
    discount_percent: h.discountPercent ?? null,
    compound_tax: h.compoundTax ?? s.compound_tax,
    period_start: h.periodStart ?? null,
    period_end: h.periodEnd ?? null,
    reminder_days: h.reminderDays ?? null,
    thank_you: h.thankYou === true,
  };
}

/** Creates a draft invoice with lines (blank when lines is empty). Owner and admin. */
export async function createInvoice(
  c: BillingCtx,
  header: InvoiceHeader,
  lines: (LineInput & { entryIds?: string[]; expenseIds?: string[]; source?: string })[] = [],
  meta: { kind?: InvoiceRow["kind"]; estimateId?: string; recurringId?: string } = {},
): Promise<Res<{ id: string }>> {
  const bad = headerError(header, true);
  if (bad) return fail(bad);
  if (lines.length > 200) return fail("An invoice can have at most 200 lines.");
  let lineList;
  try {
    lineList = lines.map((l, i) => ({
      ...lineJson(l, i),
      source: l.source ?? "manual",
      entry_ids: (l.entryIds ?? []).filter(isUuid),
      expense_ids: (l.expenseIds ?? []).filter(isUuid),
    }));
  } catch (e) {
    return fail((e as Error).message);
  }
  const payload = {
    ...(await headerJson(c, header)),
    kind: meta.kind ?? "free_form",
    estimate_id: meta.estimateId ?? null,
    recurring_id: meta.recurringId ?? null,
    lines: lineList,
  };
  const { data, error } = await c.db.rpc("create_invoice", { p_ws: c.workspaceId, p: payload });
  if (error) return fail(billingDbMessage(error));
  return { ok: true, id: data as string };
}

/** Changes an invoice's header fields. Owner and admin. */
export async function updateInvoice(c: BillingCtx, id: string, patch: Partial<InvoiceHeader>): Promise<Res> {
  if (!isUuid(id)) return fail("That invoice no longer exists.");
  const bad = headerError(patch, false);
  if (bad) return fail(bad);
  const row: Record<string, unknown> = {};
  if (patch.clientId !== undefined) row.client_id = patch.clientId;
  if (patch.number !== undefined) row.number = patch.number.trim();
  if (patch.purchaseOrder !== undefined) row.purchase_order = patch.purchaseOrder;
  if (patch.subject !== undefined) row.subject = patch.subject;
  if (patch.notes !== undefined) row.notes = patch.notes;
  if (patch.taxPercent !== undefined) row.tax_percent = patch.taxPercent;
  if (patch.tax2Percent !== undefined) row.tax2_percent = patch.tax2Percent;
  if (patch.discountPercent !== undefined) row.discount_percent = patch.discountPercent;
  if (patch.compoundTax !== undefined) row.compound_tax = patch.compoundTax;
  if (patch.periodStart !== undefined) row.period_start = patch.periodStart;
  if (patch.periodEnd !== undefined) row.period_end = patch.periodEnd;
  if (patch.reminderDays !== undefined) row.reminder_days = patch.reminderDays;
  if (patch.thankYou !== undefined) row.thank_you = patch.thankYou;
  if (patch.issueDate !== undefined || patch.paymentTerm !== undefined || patch.dueDate !== undefined) {
    const { data: cur } = await c.db.from("invoices").select("issue_date, payment_term, due_date").eq("id", id).maybeSingle();
    if (!cur) return fail("That invoice no longer exists.");
    const issue = patch.issueDate ?? (cur.issue_date as string);
    const term = patch.paymentTerm ?? (cur.payment_term as PaymentTerm);
    row.issue_date = issue;
    row.payment_term = term;
    row.due_date = dueDateFor(issue, term, patch.dueDate ?? (cur.due_date as string));
  }
  if (Object.keys(row).length === 0) return { ok: true };
  const { data, error } = await c.db.from("invoices").update(row).eq("id", id).eq("workspace_id", c.workspaceId).select("id");
  if (error) return fail(billingDbMessage(error));
  if (!data?.length) return fail("You do not have permission to change this.");
  return { ok: true };
}

/** Replaces the lines of a draft or open invoice, in order. Owner and admin. */
export async function saveInvoiceLines(c: BillingCtx, id: string, lines: LineInput[]): Promise<Res> {
  return saveLines(c, "invoice", id, lines);
}

export async function saveLines(c: BillingCtx, kind: "invoice" | "estimate", id: string, lines: LineInput[]): Promise<Res> {
  if (!isUuid(id)) return fail(`That ${kind} no longer exists.`);
  if (!Array.isArray(lines) || lines.length > 200) return fail("Keep it to 200 lines or fewer.");
  let json;
  try {
    json = lines.map(lineJson);
  } catch (e) {
    return fail((e as Error).message);
  }
  const { error } = await c.db.rpc("save_document_lines", { p_kind: kind, p_id: id, p_lines: json });
  if (error) return fail(billingDbMessage(error));
  return { ok: true };
}

/** Deletes a draft, or a sent invoice when confirm is its number. Entries and expenses on it are released. */
export async function deleteInvoice(c: BillingCtx, id: string, confirm?: string): Promise<Res> {
  if (!isUuid(id)) return fail("That invoice no longer exists.");
  const { error } = await c.db.rpc("delete_invoice", { p_invoice: id, p_confirm: confirm ?? null });
  if (error) return fail(billingDbMessage(error));
  return { ok: true };
}

/** A new draft with the same client, header and lines, dated today; no entries or payments come along. */
export async function duplicateInvoice(c: BillingCtx, id: string, today: string): Promise<Res<{ id: string }>> {
  const got = await getInvoice(c, id);
  if (!got.ok) return got;
  const { invoice, lines } = got.detail;
  return createInvoice(
    c,
    {
      clientId: invoice.client_id,
      issueDate: today,
      paymentTerm: invoice.payment_term === "custom" ? undefined : invoice.payment_term,
      purchaseOrder: invoice.purchase_order,
      subject: invoice.subject,
      notes: invoice.notes,
      taxPercent: invoice.tax_percent,
      tax2Percent: invoice.tax2_percent,
      discountPercent: invoice.discount_percent,
      compoundTax: invoice.compound_tax,
    },
    lines.map((l) => ({
      categoryId: l.category_id,
      kind: l.kind,
      description: l.description,
      quantity: String(l.quantity),
      unitPriceCents: String(l.unit_price_cents),
      taxed: l.taxed,
      taxed2: l.taxed2,
      projectId: l.project_id ?? null,
      revenueMonth: l.project_id ? monthStartOf(today) : null,
    })),
  );
}

async function setState(c: BillingCtx, id: string, state: InvoiceState): Promise<Res> {
  if (!isUuid(id)) return fail("That invoice no longer exists.");
  const { data, error } = await c.db.from("invoices").update({ state }).eq("id", id).eq("workspace_id", c.workspaceId).select("id");
  if (error) return fail(billingDbMessage(error));
  if (!data?.length) return fail("You do not have permission to change this.");
  return { ok: true };
}

/** Marks a draft as sent without an email (it was sent another way). */
export async function markInvoiceSent(c: BillingCtx, id: string): Promise<Res> {
  if (!isUuid(id)) return fail("That invoice no longer exists.");
  const { error } = await c.db.rpc("mark_document_sent", { p_kind: "invoice", p_id: id });
  if (error) return fail(billingDbMessage(error));
  return { ok: true };
}

/** Writes off an open or paid invoice (closed). */
export const writeOffInvoice = (c: BillingCtx, id: string) => setState(c, id, "closed");
/** Reopens a written-off invoice. */
export const reopenInvoice = (c: BillingCtx, id: string) => setState(c, id, "open");
/** Returns an open invoice with no payments to draft. */
export const returnInvoiceToDraft = (c: BillingCtx, id: string) => setState(c, id, "draft");

export async function recordPayment(c: BillingCtx, id: string, p: { amountCents: number; paidDate: string; note?: string }): Promise<Res<{ paymentId: string }>> {
  const demo = await refuseDemo();
  if (demo) return demo;
  if (!isUuid(id)) return fail("That invoice no longer exists.");
  if (!Number.isSafeInteger(p.amountCents) || p.amountCents <= 0) return fail("Enter an amount over $0.");
  if (!isIsoDate(p.paidDate)) return fail("Choose the payment date.");
  if ((p.note ?? "").length > 500) return fail("Keep the note under 500 characters.");
  const { data, error } = await c.db
    .from("invoice_payments")
    .insert({ workspace_id: c.workspaceId, invoice_id: id, amount_cents: p.amountCents, paid_date: p.paidDate, note: (p.note ?? "").trim() })
    .select("id")
    .single();
  if (error) return fail(billingDbMessage(error));
  return { ok: true, paymentId: data.id as string };
}

export async function deletePayment(c: BillingCtx, paymentId: string): Promise<Res> {
  const demo = await refuseDemo();
  if (demo) return demo;
  if (!isUuid(paymentId)) return fail("That payment no longer exists.");
  const { data, error } = await c.db.from("invoice_payments").delete().eq("id", paymentId).eq("workspace_id", c.workspaceId).select("id");
  if (error) return fail(billingDbMessage(error));
  if (!data?.length) return fail("You do not have permission to change this.");
  return { ok: true };
}

/** Takes one time entry off its invoice; the entry can be edited again. Owner and admin. */
export async function removeEntryFromInvoice(c: BillingCtx, entryId: string): Promise<Res> {
  if (!isUuid(entryId)) return fail("That entry no longer exists.");
  const { data, error } = await c.db.from("invoice_time_entries").delete().eq("entry_id", entryId).eq("workspace_id", c.workspaceId).select("entry_id");
  if (error) return fail(billingDbMessage(error));
  if (!data?.length) return fail("Only an owner or admin can remove an entry from an invoice.");
  return { ok: true };
}

export async function removeExpenseFromInvoice(c: BillingCtx, expenseId: string): Promise<Res> {
  if (!isUuid(expenseId)) return fail("That expense no longer exists.");
  const { error } = await c.db.rpc("remove_expense_from_invoice", { p_expense: expenseId });
  if (error) return fail(billingDbMessage(error));
  return { ok: true };
}

/** The public link token of an invoice or estimate. Owner and admin. */
export async function documentToken(c: BillingCtx, kind: "invoice" | "estimate", id: string): Promise<Res<{ token: string }>> {
  if (!isUuid(id)) return fail(`That ${kind} no longer exists.`);
  const { data, error } = await c.db.rpc("document_token", { p_kind: kind, p_id: id });
  if (error) return fail(billingDbMessage(error));
  return { ok: true, token: String(data) };
}

export async function rotateDocumentToken(c: BillingCtx, kind: "invoice" | "estimate", id: string): Promise<Res> {
  const demo = await refuseDemo();
  if (demo) return demo;
  if (!isUuid(id)) return fail(`That ${kind} no longer exists.`);
  const { error } = await c.db.rpc("rotate_document_token", { p_kind: kind, p_id: id });
  if (error) return fail(billingDbMessage(error));
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// From tracked time, a retainer month, a fixed fee
// ---------------------------------------------------------------------------------------------

export type FromTimeInput = {
  clientId: string;
  projectIds: string[];
  from: string;
  to: string;
  timeGroup: TimeGroup;
  expenseGroup: ExpenseGroup;
  includeTime: boolean;
  includeExpenses: boolean;
};

const TIME_GROUPS = new Set(["project", "task", "person", "entry"]);
const EXPENSE_GROUPS = new Set(["project", "category", "person", "expense"]);

/** The lines an invoice from tracked time would have, without writing anything. */
export async function previewFromTime(c: BillingCtx, input: FromTimeInput): Promise<Res<{ lines: DraftLine[]; entries: number; expenses: number }>> {
  if (!isUuid(input.clientId)) return fail("Choose a client.");
  if (!Array.isArray(input.projectIds) || input.projectIds.length === 0 || !input.projectIds.every(isUuid)) return fail("Choose at least one project.");
  if (!isIsoDate(input.from) || !isIsoDate(input.to) || input.from > input.to) return fail("Choose a date range.");
  if (!TIME_GROUPS.has(input.timeGroup) || !EXPENSE_GROUPS.has(input.expenseGroup)) return fail("Choose how to group the lines.");
  // Only the client's projects.
  const { data: projects, error: pe } = await c.db.from("projects").select("id").eq("workspace_id", c.workspaceId).eq("client_id", input.clientId).in("id", input.projectIds);
  if (pe) return fail(billingDbMessage(pe));
  const ids = (projects ?? []).map((p) => p.id as string);
  if (ids.length !== input.projectIds.length) return fail("Choose projects of this client.");
  const [ents, exps] = await Promise.all([
    input.includeTime
      ? c.db.rpc("uninvoiced_entries", { p_ws: c.workspaceId, p_projects: ids, p_from: input.from, p_to: input.to })
      : Promise.resolve({ data: [], error: null }),
    input.includeExpenses
      ? c.db.rpc("uninvoiced_expenses", { p_ws: c.workspaceId, p_projects: ids, p_from: input.from, p_to: input.to })
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (ents.error) return fail(billingDbMessage(ents.error));
  if (exps.error) return fail(billingDbMessage(exps.error));
  const entries: BillableEntry[] = ((ents.data ?? []) as Record<string, unknown>[]).map((r) => ({
    id: r.id as string,
    projectId: r.project_id as string,
    projectName: r.project_name as string,
    taskName: r.task_name as string,
    personName: r.member_name as string,
    date: String(r.entry_date).slice(0, 10),
    minutes: Number(r.minutes),
    rateCents: Number(r.rate_cents ?? 0),
    note: String(r.note ?? ""),
  }));
  const expenses: BillableExpense[] = ((exps.data ?? []) as Record<string, unknown>[]).map((r) => ({
    id: r.id as string,
    projectId: r.project_id as string,
    projectName: r.project_name as string,
    categoryName: r.category_name as string,
    personName: r.member_name as string,
    date: String(r.spent_date).slice(0, 10),
    amountCents: Number(r.amount_cents),
    notes: String(r.notes ?? ""),
  }));
  const lines = fromTimeLines({ entries, expenses, timeGroup: input.timeGroup, expenseGroup: input.expenseGroup, from: input.from, to: input.to });
  return { ok: true, lines, entries: entries.length, expenses: expenses.length };
}

async function categoryIds(c: BillingCtx): Promise<{ time: { id: string; name: string } | null; expense: { id: string; name: string } | null }> {
  const { data } = await c.db.from("item_categories").select("id, name, use_for_time, use_for_expenses").eq("workspace_id", c.workspaceId).is("archived_at", null);
  const rows = (data ?? []) as { id: string; name: string; use_for_time: boolean; use_for_expenses: boolean }[];
  const t = rows.find((r) => r.use_for_time);
  const x = rows.find((r) => r.use_for_expenses);
  return { time: t ? { id: t.id, name: t.name } : null, expense: x ? { id: x.id, name: x.name } : null };
}

function draftToInput(l: DraftLine, cats: Awaited<ReturnType<typeof categoryIds>>) {
  const cat = l.source === "expense" ? cats.expense : cats.time;
  return {
    categoryId: cat?.id ?? null,
    kind: cat?.name ?? (l.source === "expense" ? "Expense" : "Service"),
    description: l.description,
    quantity: l.quantity,
    unitPriceCents: l.unitPriceCents,
    projectId: l.projectId,
    revenueMonth: l.revenueMonth,
    source: l.source,
    entryIds: l.entryIds,
    expenseIds: l.expenseIds,
  };
}

/** Creates a draft invoice from tracked time and expenses, and marks them billed on it. */
export async function createFromTime(c: BillingCtx, input: FromTimeInput & { issueDate: string; paymentTerm?: PaymentTerm }): Promise<Res<{ id: string; lines: number }>> {
  const preview = await previewFromTime(c, input);
  if (!preview.ok) return preview;
  if (preview.lines.length === 0) return fail("No billable time or expenses on these projects in this range are left to invoice.");
  const cats = await categoryIds(c);
  const made = await createInvoice(
    c,
    { clientId: input.clientId, issueDate: input.issueDate, paymentTerm: input.paymentTerm, periodStart: input.from, periodEnd: input.to },
    preview.lines.map((l) => draftToInput(l, cats)),
    { kind: "time" },
  );
  if (!made.ok) return made;
  return { ok: true, id: made.id, lines: preview.lines.length };
}

export type RetainerMonth = {
  projectId: string;
  projectName: string;
  clientId: string;
  month: string;
  feeCents: number | null;
  allottedMinutes: number;
  usedMinutes: number;
  overageRateCents: number | null;
};

/** A retainer's figures for one month: fee, allotment with rollover, hours used, the project rate. */
export async function retainerMonth(c: BillingCtx, projectId: string, month: string): Promise<Res<{ retainer: RetainerMonth }>> {
  if (!isUuid(projectId)) return fail("Choose a retainer.");
  const first = monthStartOf(month);
  // The daily job has no session (memberId ""): it reads through the service-role twin.
  const { data, error } = await c.db.rpc(c.memberId ? "report_retainer_months" : "api_retainer_months", { p_ws: c.workspaceId, p_from: addMonths(first, -3), p_to: monthEndOf(first) });
  if (error) return fail(billingDbMessage(error));
  const rows = ((data ?? []) as Record<string, unknown>[]).filter((r) => r.project_id === projectId).sort((a, b) => String(a.month).localeCompare(String(b.month)));
  const row = rows.find((r) => String(r.month).slice(0, 10) === first);
  if (!row) return fail("This retainer has no terms for that month. Add terms on the project first.");
  const allot = computeAllotments(rows.map((r) => ({ month: String(r.month).slice(0, 10), monthlyMinutes: Number(r.monthly_minutes), rolloverMonths: Number(r.rollover_months), usedMinutes: Number(r.minutes) })));
  const mine = allot.find((a) => a.month === first)!;
  const { data: rate } = await c.db.from("project_rates").select("rate_cents").eq("project_id", projectId).maybeSingle();
  return {
    ok: true,
    retainer: {
      projectId,
      projectName: String(row.project_name),
      clientId: String(row.client_id),
      month: first,
      feeCents: row.monthly_fee_cents === null ? null : Number(row.monthly_fee_cents),
      allottedMinutes: mine.allottedMinutes,
      usedMinutes: Number(row.billable_minutes ?? row.minutes),
      overageRateCents: rate ? Number(rate.rate_cents) : null,
    },
  };
}

/** A draft invoice for a retainer month: the fee, hours used, and optionally the hours over. */
export async function createRetainerInvoice(
  c: BillingCtx,
  input: { projectId: string; month: string; includeOverage: boolean; issueDate: string; paymentTerm?: PaymentTerm; overageRateCents?: number | null },
  meta: { recurringId?: string } = {},
): Promise<Res<{ id: string }>> {
  const r = await retainerMonth(c, input.projectId, input.month);
  if (!r.ok) return r;
  const m = r.retainer;
  if (m.feeCents === null) return fail("This retainer has no monthly fee in its terms for that month.");
  const lines = retainerLines({
    projectId: m.projectId,
    projectName: m.projectName,
    month: m.month,
    feeCents: m.feeCents,
    allottedMinutes: m.allottedMinutes,
    usedMinutes: m.usedMinutes,
    overageRateCents: input.overageRateCents ?? m.overageRateCents,
    includeOverage: input.includeOverage,
  });
  const cats = await categoryIds(c);
  return createInvoice(
    c,
    { clientId: m.clientId, issueDate: input.issueDate, paymentTerm: input.paymentTerm, periodStart: m.month, periodEnd: monthEndOf(m.month) },
    lines.map((l) => draftToInput(l, cats)),
    { kind: meta.recurringId ? "recurring" : "retainer", recurringId: meta.recurringId },
  );
}

/** A draft invoice for part of a fixed-fee project: an amount, or a percent of the total fee. */
export async function createFixedFeeInvoice(
  c: BillingCtx,
  input: { projectId: string; mode: "amount" | "percent"; amountCents?: number; percent?: number; issueDate: string; paymentTerm?: PaymentTerm },
): Promise<Res<{ id: string }>> {
  if (!isUuid(input.projectId)) return fail("Choose a project.");
  if (!isIsoDate(input.issueDate)) return fail("Choose an issue date.");
  const [{ data: p, error }, fee] = await Promise.all([
    c.db.from("projects").select("id, name, client_id, type").eq("id", input.projectId).eq("workspace_id", c.workspaceId).maybeSingle(),
    c.db.rpc("project_fees", { p_ws: c.workspaceId, p_project_ids: [input.projectId] }),
  ]);
  if (error) return fail(billingDbMessage(error));
  if (!p) return fail("That project no longer exists.");
  const feeRow = ((fee.data ?? []) as { project_id: string; budget_cents: number | null }[])[0];
  const line = fixedFeeLine({
    projectId: p.id as string,
    projectName: p.name as string,
    month: input.issueDate,
    totalFeeCents: feeRow?.budget_cents ?? null,
    mode: input.mode,
    amountCents: input.amountCents,
    percent: input.percent,
  });
  if ("error" in line) return fail(line.error);
  const cats = await categoryIds(c);
  return createInvoice(c, { clientId: p.client_id as string, issueDate: input.issueDate, paymentTerm: input.paymentTerm }, [draftToInput(line, cats)], { kind: "fixed_fee" });
}

// ---------------------------------------------------------------------------------------------
// Uninvoiced
// ---------------------------------------------------------------------------------------------

export type UninvoicedRow = {
  projectId: string;
  projectName: string;
  projectType: string;
  clientId: string;
  clientName: string;
  clientLogoPath: string | null;
  minutes: number;
  /** Hours at rate on hourly projects; null where the caller cannot see rates. */
  timeCents: number | null;
  /** A retainer's months with time and no billed amount (typed or invoiced), and their standing fees. */
  retainerMonths: string[];
  retainerCents: number | null;
  /** A fixed fee's total less what sent invoices have billed. */
  feeLeftCents: number | null;
  expenseCents: number;
  expenseCount: number;
  firstOn: string | null;
  lastOn: string | null;
};

/** Billable time and expenses on no invoice, by project, to a date. */
export async function loadUninvoiced(c: BillingCtx, today: string): Promise<Res<{ rows: UninvoicedRow[] }>> {
  const { data, error } = await c.db.rpc("uninvoiced_by_project", { p_ws: c.workspaceId, p_to: today });
  if (error) return fail(billingDbMessage(error));
  const sums = (data ?? []) as { project_id: string; entry_minutes: number; entry_cent_minutes: number | null; first_on: string | null; last_on: string | null; months: string[]; expense_cents: number; expense_count: number }[];
  if (sums.length === 0) return { ok: true, rows: [] };
  const ids = sums.map((s) => s.project_id);
  const [projects, terms, billed, fees, invoicedTotals] = await Promise.all([
    c.db.from("projects").select("id, name, type, client_id, client:clients!inner(name, logo_path)").in("id", ids),
    c.db.from("retainer_terms").select("project_id, effective_from, monthly_fee_cents").in("project_id", ids).order("effective_from"),
    // A month with a billed amount, typed or from a sent invoice, is billed: not uninvoiced.
    c.db.from("project_billings").select("project_id, month").in("project_id", ids),
    c.db.rpc("project_fees", { p_ws: c.workspaceId, p_project_ids: ids }),
    c.db.from("project_billings").select("project_id, invoiced_cents").in("project_id", ids),
  ]);
  if (projects.error) return fail(billingDbMessage(projects.error));
  const invoicedMonths = new Set(((billed.data ?? []) as { project_id: string; month: string }[]).map((b) => `${b.project_id}|${String(b.month).slice(0, 10)}`));
  const feeOf = new Map(((fees.data ?? []) as { project_id: string; budget_cents: number | null }[]).map((f) => [f.project_id, f.budget_cents]));
  const invoicedSum = new Map<string, number>();
  for (const b of (invoicedTotals.data ?? []) as { project_id: string; invoiced_cents: number | null }[]) {
    invoicedSum.set(b.project_id, (invoicedSum.get(b.project_id) ?? 0) + Number(b.invoiced_cents ?? 0));
  }
  const termsOf = new Map<string, { from: string; fee: number | null }[]>();
  for (const t of (terms.data ?? []) as { project_id: string; effective_from: string; monthly_fee_cents: number | null }[]) {
    const list = termsOf.get(t.project_id) ?? [];
    list.push({ from: t.effective_from, fee: t.monthly_fee_cents === null ? null : Number(t.monthly_fee_cents) });
    termsOf.set(t.project_id, list);
  }
  type P = { id: string; name: string; type: string; client_id: string; client: { name: string; logo_path: string | null } };
  const projectOf = new Map(((projects.data ?? []) as unknown as P[]).map((p) => [p.id, p]));
  const rows: UninvoicedRow[] = [];
  for (const s of sums) {
    const p = projectOf.get(s.project_id);
    if (!p || p.type === "internal" || p.type === "time_off") continue;
    const months = (s.months ?? []).map((m) => String(m).slice(0, 10)).filter((m) => !invoicedMonths.has(`${p.id}|${m}`)).sort();
    let retainerCents: number | null = null;
    if (p.type === "retainer") {
      const list = termsOf.get(p.id) ?? [];
      for (const m of months) {
        const t = [...list].reverse().find((x) => x.from <= monthEndOf(m));
        if (t?.fee != null) retainerCents = (retainerCents ?? 0) + t.fee;
      }
    }
    const fee = feeOf.get(p.id) ?? null;
    rows.push({
      projectId: p.id,
      projectName: p.name,
      projectType: p.type,
      clientId: p.client_id,
      clientName: p.client.name,
      clientLogoPath: p.client.logo_path,
      minutes: Number(s.entry_minutes),
      timeCents: p.type === "hourly" && s.entry_cent_minutes !== null ? Math.round(Number(s.entry_cent_minutes) / 60) : null,
      retainerMonths: p.type === "retainer" ? months : [],
      retainerCents,
      feeLeftCents: p.type === "fixed_fee" && fee !== null ? Math.max(0, Number(fee) - (invoicedSum.get(p.id) ?? 0)) : null,
      expenseCents: Number(s.expense_cents),
      expenseCount: Number(s.expense_count),
      firstOn: s.first_on ? String(s.first_on).slice(0, 10) : null,
      lastOn: s.last_on ? String(s.last_on).slice(0, 10) : null,
    });
  }
  rows.sort((a, b) => a.clientName.localeCompare(b.clientName) || a.projectName.localeCompare(b.projectName));
  return { ok: true, rows };
}

// ---------------------------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------------------------

function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  // A cell a spreadsheet would read as a formula starts with a quote.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header: string[], rows: unknown[][]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

const dollars = (cents: number) => (cents / 100).toFixed(2);

/** The invoice list as CSV, one row per invoice. */
export function invoicesCsv(invoices: InvoiceListItem[]): string {
  return toCsv(
    ["Number", "Client", "Subject", "Purchase order", "Issue date", "Due date", "State", "Currency", "Subtotal", "Discount", "Tax", "Second tax", "Total", "Paid", "Due", "Sent", "Paid date"],
    invoices.map((i) => [
      i.number, i.client_name, i.subject, i.purchase_order, i.issue_date, i.due_date, i.state === "closed" ? "written off" : i.state === "open" ? "sent" : i.state,
      i.currency, dollars(i.subtotal_cents), dollars(i.discount_cents), dollars(i.tax_cents), dollars(i.tax2_cents), dollars(i.total_cents),
      dollars(i.paid_cents), dollars(i.due_cents), i.sent_at?.slice(0, 10) ?? "", i.paid_date ?? "",
    ]),
  );
}
