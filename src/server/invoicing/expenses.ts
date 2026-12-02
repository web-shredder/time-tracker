import "server-only";
import { randomUUID } from "node:crypto";
import { createServiceSupabase } from "@/lib/supabase/service";
import { checkImage } from "@/server/logos/icons";
import { billingDbMessage, type BillingCtx, type Res } from "./context";
import { isIsoDate, isUuid, toCsv } from "./invoices";
import { refuseDemo } from "@/server/demo/guard";

// Expenses: a person's own, a manager's projects, everyone's for owners and admins (row-level
// security, migration 0053). Receipts are in the private "receipts" bucket at
// <workspace id>/<uuid>.<ext>; the browser uploads to a one-time signed upload URL the server
// makes for the expense, and the server then checks the file's bytes before it links it. A
// receipt is read through a signed URL that lasts 5 minutes, made after the person's own client
// could read the expense.

export const RECEIPT_BUCKET = "receipts";
export const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;
const RECEIPT_TYPES: Record<string, { ext: string }> = {
  "image/png": { ext: "png" },
  "image/jpeg": { ext: "jpg" },
  "image/webp": { ext: "webp" },
  "image/gif": { ext: "gif" },
  "application/pdf": { ext: "pdf" },
};
const PATH = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.(png|jpg|webp|gif|pdf)$/;

export const EXPENSE_COLUMNS =
  "id, workspace_id, member_id, project_id, category_id, spent_date, units, unit_price_cents, amount_cents, notes, billable, receipt_path, receipt_name, receipt_size, receipt_type, invoice_id, created_at, updated_at";

export type ExpenseRow = {
  id: string;
  member_id: string;
  project_id: string;
  category_id: string;
  spent_date: string;
  units: number | null;
  unit_price_cents: number | null;
  amount_cents: number;
  notes: string;
  billable: boolean;
  receipt_path: string | null;
  receipt_name: string | null;
  receipt_size: number | null;
  receipt_type: string | null;
  invoice_id: string | null;
  created_at: string;
  updated_at: string;
};

export type ExpenseListItem = ExpenseRow & {
  member_name: string;
  project_name: string;
  project_type: string;
  client_id: string;
  client_name: string;
  client_logo_path: string | null;
  category_name: string;
  unit_name: string | null;
  /** The invoice number when it is on one, and whether the caller may open the invoice. */
  invoice_number: string | null;
  invoice_state: string | null;
  invoice_readable: boolean;
};

const fail = (error: string) => ({ ok: false as const, error });

export type ExpenseFilter = { from: string; to: string; memberId?: string; projectId?: string; clientId?: string; categoryId?: string };

export async function listExpenses(c: BillingCtx, f: ExpenseFilter): Promise<Res<{ expenses: ExpenseListItem[] }>> {
  if (!isIsoDate(f.from) || !isIsoDate(f.to)) return fail("Choose a date range.");
  let q = c.db
    .from("expenses")
    .select(`${EXPENSE_COLUMNS}, member:members!expenses_workspace_id_member_id_fkey!inner(name, email), project:projects!inner(name, type, client_id, client:clients!inner(name, logo_path)), category:expense_categories!inner(name, unit_name)`)
    .eq("workspace_id", c.workspaceId)
    .gte("spent_date", f.from)
    .lte("spent_date", f.to)
    .order("spent_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(5000);
  if (f.memberId && isUuid(f.memberId)) q = q.eq("member_id", f.memberId);
  if (f.projectId && isUuid(f.projectId)) q = q.eq("project_id", f.projectId);
  if (f.categoryId && isUuid(f.categoryId)) q = q.eq("category_id", f.categoryId);
  const { data, error } = await q;
  if (error) return fail(billingDbMessage(error));
  type Row = ExpenseRow & {
    member: { name: string; email: string };
    project: { name: string; type: string; client_id: string; client: { name: string; logo_path: string | null } };
    category: { name: string; unit_name: string | null };
  };
  let rows = (data ?? []) as unknown as Row[];
  if (f.clientId && isUuid(f.clientId)) rows = rows.filter((r) => r.project.client_id === f.clientId);
  const onInvoice = rows.filter((r) => r.invoice_id).map((r) => r.id);
  const marks = new Map<string, { number: string; state: string; readable: boolean }>();
  if (onInvoice.length) {
    const { data: m } = await c.db.rpc("expense_invoice_marks", { p_ws: c.workspaceId, p_expenses: onInvoice });
    for (const x of (m ?? []) as { expense_id: string; invoice_id: string | null; number: string; state: string }[]) {
      marks.set(x.expense_id, { number: x.number, state: x.state, readable: x.invoice_id !== null });
    }
  }
  return {
    ok: true,
    expenses: rows.map(({ member, project, category, ...r }) => {
      const mark = marks.get(r.id);
      return {
        ...r,
        amount_cents: Number(r.amount_cents),
        units: r.units === null ? null : Number(r.units),
        unit_price_cents: r.unit_price_cents === null ? null : Number(r.unit_price_cents),
        member_name: member.name || member.email,
        project_name: project.name,
        project_type: project.type,
        client_id: project.client_id,
        client_name: project.client.name,
        client_logo_path: project.client.logo_path,
        category_name: category.name,
        unit_name: category.unit_name,
        invoice_number: mark?.number ?? null,
        invoice_state: mark?.state ?? null,
        invoice_readable: mark?.readable ?? false,
      };
    }),
  };
}

export type ExpenseInput = {
  memberId?: string;
  projectId: string;
  categoryId: string;
  spentDate: string;
  /** For a unit category. */
  units?: number | null;
  /** For other categories. */
  amountCents?: number | null;
  notes?: string;
  billable?: boolean;
};

function inputRow(e: ExpenseInput): Record<string, unknown> | string {
  if (!isUuid(e.projectId)) return "Choose a project.";
  if (!isUuid(e.categoryId)) return "Choose a category.";
  if (!isIsoDate(e.spentDate)) return "Choose a date.";
  if ((e.notes ?? "").length > 2000) return "Keep the notes under 2,000 characters.";
  const row: Record<string, unknown> = { project_id: e.projectId, category_id: e.categoryId, spent_date: e.spentDate, notes: (e.notes ?? "").trim() };
  if (e.units !== undefined && e.units !== null) {
    if (!(typeof e.units === "number" && e.units >= 0 && e.units <= 1_000_000 && Math.round(e.units * 100) === e.units * 100)) return "Enter the number of units, with up to two decimals.";
    row.units = e.units;
    row.amount_cents = 0;
  } else {
    if (!Number.isSafeInteger(e.amountCents) || (e.amountCents as number) < 0 || (e.amountCents as number) > 100_000_000_000) return "Enter the amount.";
    row.amount_cents = e.amountCents;
    row.units = null;
  }
  if (e.billable !== undefined) row.billable = e.billable;
  if (e.memberId !== undefined) {
    if (!isUuid(e.memberId)) return "Choose a person.";
    row.member_id = e.memberId;
  }
  return row;
}

export async function createExpense(c: BillingCtx, e: ExpenseInput): Promise<Res<{ id: string }>> {
  const row = inputRow(e);
  if (typeof row === "string") return fail(row);
  const { data, error } = await c.db
    .from("expenses")
    .insert({ billable: true, member_id: c.memberId, ...row, workspace_id: c.workspaceId })
    .select("id")
    .single();
  if (error) return fail(billingDbMessage(error));
  return { ok: true, id: data.id as string };
}

export async function updateExpense(c: BillingCtx, id: string, e: ExpenseInput): Promise<Res> {
  if (!isUuid(id)) return fail("That expense no longer exists.");
  const row = inputRow(e);
  if (typeof row === "string") return fail(row);
  const { data, error } = await c.db.from("expenses").update(row).eq("id", id).eq("workspace_id", c.workspaceId).select("id");
  if (error) return fail(billingDbMessage(error));
  if (!data?.length) return fail("You do not have permission to change this expense.");
  return { ok: true };
}

export async function deleteExpense(c: BillingCtx, id: string): Promise<Res> {
  const demo = await refuseDemo();
  if (demo) return demo;
  if (!isUuid(id)) return fail("That expense no longer exists.");
  const { data, error } = await c.db.from("expenses").delete().eq("id", id).eq("workspace_id", c.workspaceId).select("receipt_path");
  if (error) return fail(billingDbMessage(error));
  if (!data?.length) return fail("You do not have permission to delete this expense.");
  const path = data[0].receipt_path as string | null;
  if (path && PATH.test(path)) await createServiceSupabase().storage.from(RECEIPT_BUCKET).remove([path]);
  return { ok: true };
}

/**
 * The expense as the caller's own client reads it: its receipt path. Reading it is the same rule
 * as changing it (the update policy is the select policy with the module on, and the callers
 * here come through billingContext, which checked the module); a receipt may be attached to an
 * expense in a closed month or on an invoice, since it changes no figure.
 */
async function readable(c: BillingCtx, id: string): Promise<{ ok: true; path: string | null; ws: string } | { ok: false; error: string }> {
  if (!isUuid(id)) return fail("That expense no longer exists.");
  const { data, error } = await c.db.from("expenses").select("workspace_id, receipt_path").eq("id", id).eq("workspace_id", c.workspaceId).maybeSingle();
  if (error) return fail(billingDbMessage(error));
  if (!data) return fail("That expense no longer exists.");
  return { ok: true, path: data.receipt_path as string | null, ws: data.workspace_id as string };
}

/**
 * A one-time upload URL for a receipt: the browser uploads the file there, then calls
 * attachReceipt with the path. The type and size are checked again after the upload.
 */
export async function receiptUploadUrl(c: BillingCtx, id: string, file: { type: string; size: number }): Promise<Res<{ path: string; token: string; signedUrl: string }>> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const r = await readable(c, id);
  if (!r.ok) return r;
  const kind = RECEIPT_TYPES[file.type];
  if (!kind) return fail("Attach a photo (PNG, JPEG, WebP or GIF) or a PDF.");
  if (!(file.size > 0 && file.size <= MAX_RECEIPT_BYTES)) return fail("The receipt is over 10 MB. Choose a smaller file.");
  const path = `${c.workspaceId}/${randomUUID()}.${kind.ext}`;
  const { data, error } = await createServiceSupabase().storage.from(RECEIPT_BUCKET).createSignedUploadUrl(path);
  if (error || !data) return fail("The receipt could not be uploaded. Try again.");
  return { ok: true, path, token: data.token, signedUrl: data.signedUrl };
}

/** Checks an uploaded receipt's bytes and links it to the expense, removing any earlier one. */
export async function attachReceipt(c: BillingCtx, id: string, path: string, name: string): Promise<Res> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const r = await readable(c, id);
  if (!r.ok) return r;
  if (!PATH.test(path) || !path.startsWith(`${c.workspaceId}/`)) return fail("That upload is not valid. Try again.");
  const store = createServiceSupabase().storage.from(RECEIPT_BUCKET);
  const { data: blob, error } = await store.download(path);
  if (error || !blob) return fail("The receipt did not upload. Try again.");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const kind = receiptKind(bytes);
  const ext = path.split(".").pop();
  if (!kind || bytes.length > MAX_RECEIPT_BYTES || RECEIPT_TYPES[kind].ext !== ext) {
    await store.remove([path]);
    return fail("Attach a photo (PNG, JPEG, WebP or GIF) or a PDF up to 10 MB.");
  }
  const service = createServiceSupabase();
  const { error: upd } = await service
    .from("expenses")
    .update({ receipt_path: path, receipt_name: cleanFileName(name), receipt_size: bytes.length, receipt_type: kind })
    .eq("id", id)
    .eq("workspace_id", c.workspaceId);
  if (upd) {
    await store.remove([path]);
    return fail(billingDbMessage(upd));
  }
  if (r.path && r.path !== path && PATH.test(r.path)) await store.remove([r.path]);
  return { ok: true };
}

export async function removeReceipt(c: BillingCtx, id: string): Promise<Res> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const r = await readable(c, id);
  if (!r.ok) return r;
  await createServiceSupabase().from("expenses").update({ receipt_path: null, receipt_name: null, receipt_size: null, receipt_type: null }).eq("id", id).eq("workspace_id", c.workspaceId);
  if (r.path && PATH.test(r.path)) await createServiceSupabase().storage.from(RECEIPT_BUCKET).remove([r.path]);
  return { ok: true };
}

/** A 5-minute link to a receipt the caller can read. */
export async function receiptUrl(c: BillingCtx, id: string): Promise<Res<{ url: string }>> {
  const r = await readable(c, id);
  if (!r.ok) return r;
  if (!r.path || !PATH.test(r.path) || !r.path.startsWith(`${r.ws}/`)) return fail("This expense has no receipt.");
  const { data, error } = await createServiceSupabase().storage.from(RECEIPT_BUCKET).createSignedUrl(r.path, 300);
  if (error || !data) return fail("The receipt could not be opened. Try again.");
  return { ok: true, url: data.signedUrl };
}

/** The receipt's kind from its first bytes; SVG and every other type are refused. */
export function receiptKind(bytes: Uint8Array): keyof typeof RECEIPT_TYPES | null {
  if (bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d) return "application/pdf";
  const img = checkImage(bytes, ["png", "jpeg", "webp", "gif"]);
  return img.ok && img.contentType in RECEIPT_TYPES ? (img.contentType as keyof typeof RECEIPT_TYPES) : null;
}

function cleanFileName(name: string): string {
  const n = String(name ?? "").replace(/[\u0000-\u001f\u007f/\\]/g, " ").replace(/\s+/g, " ").trim();
  return (n || "receipt").slice(0, 200);
}

/** Removes every receipt of a workspace (workspace deletion). */
export function receiptFiles() {
  return createServiceSupabase().storage.from(RECEIPT_BUCKET);
}

// ---------------------------------------------------------------------------------------------
// Report and CSV
// ---------------------------------------------------------------------------------------------

export type ExpenseGroupBy = "person" | "project" | "category" | "client";

export function groupExpenses(rows: ExpenseListItem[], by: ExpenseGroupBy) {
  const map = new Map<string, { key: string; name: string; logoPath: string | null; count: number; cents: number; billableCents: number; invoicedCents: number }>();
  for (const r of rows) {
    const key = by === "person" ? r.member_id : by === "project" ? r.project_id : by === "category" ? r.category_id : r.client_id;
    const name = by === "person" ? r.member_name : by === "project" ? `${r.client_name}, ${r.project_name}` : by === "category" ? r.category_name : r.client_name;
    const g = map.get(key) ?? { key, name, logoPath: by === "client" || by === "project" ? r.client_logo_path : null, count: 0, cents: 0, billableCents: 0, invoicedCents: 0 };
    g.count += 1;
    g.cents += r.amount_cents;
    if (r.billable) g.billableCents += r.amount_cents;
    if (r.invoice_id) g.invoicedCents += r.amount_cents;
    map.set(key, g);
  }
  return [...map.values()].sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name));
}

export function expensesCsv(rows: ExpenseListItem[]): string {
  return toCsv(
    ["Date", "Person", "Client", "Project", "Category", "Units", "Unit", "Unit price", "Amount", "Billable", "Invoice", "Notes", "Receipt"],
    rows.map((r) => [
      r.spent_date, r.member_name, r.client_name, r.project_name, r.category_name,
      r.units ?? "", r.unit_name ?? "", r.unit_price_cents === null ? "" : (r.unit_price_cents / 100).toFixed(4).replace(/0{1,2}$/, ""),
      (r.amount_cents / 100).toFixed(2), r.billable ? "Yes" : "No", r.invoice_number ?? "", r.notes, r.receipt_path ? "Yes" : "No",
    ]),
  );
}
