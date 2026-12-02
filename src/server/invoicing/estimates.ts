import "server-only";
import { billingDbMessage, type BillingCtx, type Res } from "./context";
import { isIsoDate, isUuid, saveLines, type DocumentEvent, type DocumentMessage, type LineInput, type LineRow } from "./invoices";
import { dueDateFor, type PaymentTerm } from "@/domain/invoices/dates";
import { loadBillingSettings } from "./settings";

// Estimates: the same shape as invoices without payments. A client accepts or declines on the
// public page; an owner or admin can also record the answer. An accepted estimate becomes a
// draft invoice (public.convert_estimate), and optionally a project with its fee and hours.

export type EstimateState = "draft" | "sent" | "accepted" | "declined";

export const ESTIMATE_COLUMNS =
  "id, workspace_id, client_id, project_id, number, purchase_order, subject, notes, issue_date, currency, tax_percent, tax2_percent, discount_percent, compound_tax, subtotal_cents, discount_cents, tax_cents, tax2_cents, total_cents, state, sent_at, accepted_at, declined_at, decided_by_name, first_viewed_at, last_viewed_at, view_count, invoice_id, created_by, created_at, updated_at";

export type EstimateRow = {
  id: string;
  workspace_id: string;
  client_id: string;
  project_id: string | null;
  number: string;
  purchase_order: string;
  subject: string;
  notes: string;
  issue_date: string;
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
  state: EstimateState;
  sent_at: string | null;
  accepted_at: string | null;
  declined_at: string | null;
  decided_by_name: string | null;
  first_viewed_at: string | null;
  last_viewed_at: string | null;
  view_count: number;
  invoice_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type EstimateListItem = EstimateRow & { client_name: string; client_logo_path: string | null };

const fail = (error: string) => ({ ok: false as const, error });

export async function listEstimates(c: BillingCtx, filter: { state?: EstimateState | "all"; clientId?: string; q?: string } = {}): Promise<Res<{ estimates: EstimateListItem[] }>> {
  let q = c.db
    .from("estimates")
    .select(`${ESTIMATE_COLUMNS}, client:clients!inner(name, logo_path)`)
    .eq("workspace_id", c.workspaceId)
    .order("issue_date", { ascending: false })
    .order("number", { ascending: false })
    .limit(5000);
  if (filter.state && filter.state !== "all") q = q.eq("state", filter.state);
  if (filter.clientId && isUuid(filter.clientId)) q = q.eq("client_id", filter.clientId);
  const { data, error } = await q;
  if (error) return fail(billingDbMessage(error));
  type Row = EstimateRow & { client: { name: string; logo_path: string | null } };
  let rows = ((data ?? []) as unknown as Row[]).map(({ client, ...r }) => ({ ...r, client_name: client.name, client_logo_path: client.logo_path }));
  const text = filter.q?.trim().toLowerCase();
  if (text) rows = rows.filter((r) => `${r.number} ${r.subject} ${r.purchase_order} ${r.client_name}`.toLowerCase().includes(text));
  return { ok: true, estimates: rows };
}

export type EstimateDetail = {
  estimate: EstimateRow;
  client: { id: string; name: string; logo_path: string | null };
  lines: LineRow[];
  events: DocumentEvent[];
  messages: DocumentMessage[];
};

export async function getEstimate(c: BillingCtx, id: string): Promise<Res<{ detail: EstimateDetail }>> {
  if (!isUuid(id)) return fail("That estimate no longer exists.");
  const [est, lines, events, msgs] = await Promise.all([
    c.db.from("estimates").select(`${ESTIMATE_COLUMNS}, client:clients!inner(id, name, logo_path)`).eq("id", id).eq("workspace_id", c.workspaceId).maybeSingle(),
    c.db.from("estimate_line_items").select("id, estimate_id, position, category_id, kind, description, quantity, unit_price_cents, amount_cents, taxed, taxed2").eq("estimate_id", id).order("position").order("created_at"),
    c.db.from("document_events").select("id, event, member_id, detail, created_at").eq("estimate_id", id).order("created_at"),
    c.db.from("document_messages").select("id, kind, recipients, subject, body, attach_pdf, send_me_a_copy, sent_by, status, error, created_at").eq("estimate_id", id).order("created_at"),
  ]);
  if (est.error) return fail(billingDbMessage(est.error));
  if (!est.data) return fail("That estimate no longer exists.");
  const { client, ...estimate } = est.data as unknown as EstimateRow & { client: EstimateDetail["client"] };
  return {
    ok: true,
    detail: {
      estimate,
      client,
      lines: (lines.data ?? []) as LineRow[],
      events: (events.data ?? []) as DocumentEvent[],
      messages: (msgs.data ?? []) as DocumentMessage[],
    },
  };
}

export type EstimateHeader = {
  clientId: string;
  projectId?: string | null;
  number?: string;
  purchaseOrder?: string;
  subject?: string;
  notes?: string;
  issueDate: string;
  taxPercent?: number | null;
  tax2Percent?: number | null;
  discountPercent?: number | null;
  compoundTax?: boolean;
};

function headerRow(h: Partial<EstimateHeader>): Record<string, unknown> | string {
  const row: Record<string, unknown> = {};
  if (h.clientId !== undefined) {
    if (!isUuid(h.clientId)) return "Choose a client.";
    row.client_id = h.clientId;
  }
  if (h.projectId !== undefined) {
    if (h.projectId !== null && !isUuid(h.projectId)) return "Choose a project.";
    row.project_id = h.projectId;
  }
  if (h.issueDate !== undefined) {
    if (!isIsoDate(h.issueDate)) return "Choose an issue date.";
    row.issue_date = h.issueDate;
  }
  for (const [k, col, max] of [["number", "number", 40], ["purchaseOrder", "purchase_order", 100], ["subject", "subject", 200], ["notes", "notes", 5000]] as const) {
    const v = h[k];
    if (v === undefined) continue;
    if (typeof v !== "string" || v.length > max) return `Keep it under ${max.toLocaleString("en-US")} characters.`;
    row[col] = k === "number" ? v.trim() : v;
  }
  for (const [k, col] of [["taxPercent", "tax_percent"], ["tax2Percent", "tax2_percent"], ["discountPercent", "discount_percent"]] as const) {
    const v = h[k];
    if (v === undefined) continue;
    if (v !== null && (typeof v !== "number" || v < 0 || v > 100)) return "Enter percents from 0 to 100.";
    row[col] = v;
  }
  if (h.compoundTax !== undefined) row.compound_tax = h.compoundTax === true;
  return row;
}

/** A draft estimate with lines. Owner and admin. */
export async function createEstimate(c: BillingCtx, header: EstimateHeader, lines: LineInput[] = []): Promise<Res<{ id: string }>> {
  if (!isUuid(header.clientId)) return fail("Choose a client.");
  if (!isIsoDate(header.issueDate)) return fail("Choose an issue date.");
  const row = headerRow(header);
  if (typeof row === "string") return fail(row);
  const s = await loadBillingSettings(c);
  const { data, error } = await c.db
    .from("estimates")
    .insert({
      notes: s.estimate_notes,
      tax_percent: s.tax_percent,
      tax2_percent: s.tax2_percent,
      compound_tax: s.compound_tax,
      number: "",
      ...row,
      workspace_id: c.workspaceId,
    })
    .select("id")
    .single();
  if (error) return fail(billingDbMessage(error));
  const id = data.id as string;
  if (lines.length) {
    const saved = await saveLines(c, "estimate", id, lines);
    if (!saved.ok) {
      await c.db.from("estimates").delete().eq("id", id);
      return saved;
    }
  }
  return { ok: true, id };
}

export async function updateEstimate(c: BillingCtx, id: string, patch: Partial<EstimateHeader>): Promise<Res> {
  if (!isUuid(id)) return fail("That estimate no longer exists.");
  const row = headerRow(patch);
  if (typeof row === "string") return fail(row);
  if (!Object.keys(row).length) return { ok: true };
  const { data, error } = await c.db.from("estimates").update(row).eq("id", id).eq("workspace_id", c.workspaceId).select("id");
  if (error) return fail(billingDbMessage(error));
  if (!data?.length) return fail("You do not have permission to change this.");
  return { ok: true };
}

export const saveEstimateLines = (c: BillingCtx, id: string, lines: LineInput[]) => saveLines(c, "estimate", id, lines);

export async function deleteEstimate(c: BillingCtx, id: string): Promise<Res> {
  if (!isUuid(id)) return fail("That estimate no longer exists.");
  const { data, error } = await c.db.from("estimates").delete().eq("id", id).eq("workspace_id", c.workspaceId).select("id");
  if (error) return fail(billingDbMessage(error));
  if (!data?.length) return fail("You do not have permission to delete this.");
  return { ok: true };
}

export async function markEstimateSent(c: BillingCtx, id: string): Promise<Res> {
  if (!isUuid(id)) return fail("That estimate no longer exists.");
  const { error } = await c.db.rpc("mark_document_sent", { p_kind: "estimate", p_id: id });
  if (error) return fail(billingDbMessage(error));
  return { ok: true };
}

/** Records the client's answer given another way, or returns an answered estimate to sent. */
export async function setEstimateState(c: BillingCtx, id: string, state: "accepted" | "declined" | "sent" | "draft"): Promise<Res> {
  if (!isUuid(id)) return fail("That estimate no longer exists.");
  const { data, error } = await c.db.from("estimates").update({ state }).eq("id", id).eq("workspace_id", c.workspaceId).select("id");
  if (error) return fail(billingDbMessage(error));
  if (!data?.length) return fail("You do not have permission to change this.");
  return { ok: true };
}

export async function duplicateEstimate(c: BillingCtx, id: string, today: string): Promise<Res<{ id: string }>> {
  const got = await getEstimate(c, id);
  if (!got.ok) return got;
  const { estimate: e, lines } = got.detail;
  return createEstimate(
    c,
    { clientId: e.client_id, projectId: e.project_id, issueDate: today, purchaseOrder: e.purchase_order, subject: e.subject, notes: e.notes, taxPercent: e.tax_percent, tax2Percent: e.tax2_percent, discountPercent: e.discount_percent, compoundTax: e.compound_tax },
    lines.map((l) => ({ categoryId: l.category_id, kind: l.kind, description: l.description, quantity: String(l.quantity), unitPriceCents: String(l.unit_price_cents), taxed: l.taxed, taxed2: l.taxed2 })),
  );
}

/**
 * Turns an accepted estimate into a draft invoice with its lines. With createProject, it first
 * creates a fixed-fee project for the client with the estimate's subtotal as its fee and the
 * hours budget given, and links the invoice's lines to it.
 */
export async function convertEstimate(
  c: BillingCtx,
  id: string,
  opts: { issueDate: string; paymentTerm?: PaymentTerm; projectId?: string | null; createProject?: { name: string; budgetMinutes: number | null } | null },
): Promise<Res<{ invoiceId: string; projectId: string | null }>> {
  if (!isUuid(id)) return fail("That estimate no longer exists.");
  if (!isIsoDate(opts.issueDate)) return fail("Choose an issue date.");
  const got = await getEstimate(c, id);
  if (!got.ok) return got;
  const e = got.detail.estimate;
  // Checked before a project is made, so a refusal leaves nothing behind.
  if (e.state !== "accepted") return fail("Only an accepted estimate can become an invoice.");
  if (e.invoice_id) return fail("This estimate already has an invoice.");
  let projectId = opts.projectId && isUuid(opts.projectId) ? opts.projectId : null;
  let createdProject: string | null = null;
  if (opts.createProject) {
    const name = opts.createProject.name.trim().replace(/\s+/g, " ");
    if (!name || name.length > 200) return fail("Enter a project name under 200 characters.");
    const minutes = opts.createProject.budgetMinutes;
    if (minutes !== null && !(Number.isInteger(minutes) && minutes >= 0)) return fail("Enter the hours budget.");
    const { data, error } = await c.db
      .from("projects")
      .insert({ workspace_id: c.workspaceId, client_id: e.client_id, name, type: "fixed_fee", budget_minutes: minutes, starts_on: opts.issueDate })
      .select("id")
      .single();
    if (error) return fail(billingDbMessage(error));
    projectId = data.id as string;
    createdProject = projectId;
    // The fee and hours through the budgets function (migration 0049), which records the change;
    // the hours budget was set by a person, so its source is 'set'.
    const fee = await c.db.rpc("set_project_budget", {
      p_project: projectId,
      p_budget_minutes: minutes,
      p_source: minutes === null ? null : "set",
      p_budget_cents: e.subtotal_cents,
      p_starts_on: opts.issueDate,
      p_ends_on: null,
      p_note: `From estimate ${e.number}`,
    });
    if (fee.error) {
      await c.db.from("projects").delete().eq("id", projectId);
      return fail(billingDbMessage(fee.error));
    }
  }
  const s = await loadBillingSettings(c);
  const term = opts.paymentTerm ?? s.payment_term;
  const { data, error } = await c.db.rpc("convert_estimate", {
    p_estimate: id,
    p_issue_date: opts.issueDate,
    p_due_date: dueDateFor(opts.issueDate, term),
    p_project: projectId,
  });
  if (error) {
    if (createdProject) await c.db.from("projects").delete().eq("id", createdProject);
    return fail(billingDbMessage(error));
  }
  const invoiceId = data as string;
  await c.db.from("invoices").update({ payment_term: term }).eq("id", invoiceId);
  return { ok: true, invoiceId, projectId };
}
