import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { MODULES, type ModuleKey } from "@/domain/modules";
import { unknownPlaceholders } from "@/domain/invoices/templates";
import { billingDbMessage, type BillingCtx, type Res } from "./context";
import { refuseDemo } from "@/server/demo/guard";

// Settings for invoices, estimates and expenses (workspace_billing_settings), the item and
// expense categories, the modules, and client contacts.

export type BillingSettings = {
  currency: string;
  invoice_prefix: string;
  invoice_next_number: number;
  estimate_prefix: string;
  estimate_next_number: number;
  payment_term: "upon_receipt" | "net_15" | "net_30" | "net_45" | "net_60";
  tax_name: string;
  tax_percent: number | null;
  tax2_name: string;
  tax2_percent: number | null;
  compound_tax: boolean;
  invoice_notes: string;
  estimate_notes: string;
  payment_instructions: string;
  payment_url: string | null;
  address: string;
  tax_id: string;
  invoice_email_subject: string;
  invoice_email_body: string;
  reminder_email_subject: string;
  reminder_email_body: string;
  thanks_email_subject: string;
  thanks_email_body: string;
  estimate_email_subject: string;
  estimate_email_body: string;
  managers_read_documents: boolean;
  daily_send_limit: number;
};

export const SETTINGS_COLUMNS =
  "currency, invoice_prefix, invoice_next_number, estimate_prefix, estimate_next_number, payment_term, tax_name, tax_percent, tax2_name, tax2_percent, compound_tax, invoice_notes, estimate_notes, payment_instructions, payment_url, address, tax_id, invoice_email_subject, invoice_email_body, reminder_email_subject, reminder_email_body, thanks_email_subject, thanks_email_body, estimate_email_subject, estimate_email_body, managers_read_documents, daily_send_limit";

export const DEFAULT_SETTINGS: BillingSettings = {
  currency: "USD",
  invoice_prefix: "",
  invoice_next_number: 1,
  estimate_prefix: "",
  estimate_next_number: 1,
  payment_term: "net_30",
  tax_name: "Tax",
  tax_percent: null,
  tax2_name: "Second tax",
  tax2_percent: null,
  compound_tax: false,
  invoice_notes: "",
  estimate_notes: "",
  payment_instructions: "",
  payment_url: null,
  address: "",
  tax_id: "",
  invoice_email_subject: "Invoice {number} from {workspace}",
  invoice_email_body: "Hello,\n\nInvoice {number} for {amount} is attached. It is due on {due_date}.\n\nView it online: {link}\n\nThank you,\n{workspace}",
  reminder_email_subject: "Reminder: invoice {number} is past due",
  reminder_email_body: "Hello,\n\nInvoice {number} for {amount} was due on {due_date}. {due_amount} is still open.\n\nView it online: {link}\n\nThank you,\n{workspace}",
  thanks_email_subject: "Payment received for invoice {number}",
  thanks_email_body: "Hello,\n\nWe received your payment for invoice {number}. Thank you.\n\n{workspace}",
  estimate_email_subject: "Estimate {number} from {workspace}",
  estimate_email_body: "Hello,\n\nEstimate {number} for {amount} is attached. You can accept or decline it online: {link}\n\nThank you,\n{workspace}",
  managers_read_documents: false,
  daily_send_limit: 50,
};

/** Adds the defaults a workspace is missing (settings row, categories). Any member may call it. */
export async function ensureBillingSetup(db: SupabaseClient, workspaceId: string): Promise<void> {
  const { error } = await db.rpc("ensure_billing_setup", { ws: workspaceId });
  if (error && !/does not exist|schema cache/.test(error.message)) console.error("ensure_billing_setup", error.message);
}

/** The workspace's settings; the defaults for a role that cannot read them. */
export async function loadBillingSettings(c: BillingCtx): Promise<BillingSettings> {
  const { data } = await c.db.from("workspace_billing_settings").select(SETTINGS_COLUMNS).eq("workspace_id", c.workspaceId).maybeSingle();
  if (!data) return DEFAULT_SETTINGS;
  const d = data as unknown as BillingSettings;
  return { ...d, tax_percent: d.tax_percent === null ? null : Number(d.tax_percent), tax2_percent: d.tax2_percent === null ? null : Number(d.tax2_percent) };
}

const TEXT_LIMITS: Partial<Record<keyof BillingSettings, number>> = {
  invoice_prefix: 20, estimate_prefix: 20, tax_name: 40, tax2_name: 40, invoice_notes: 5000, estimate_notes: 5000,
  payment_instructions: 2000, address: 500, tax_id: 100,
  invoice_email_subject: 200, invoice_email_body: 5000, reminder_email_subject: 200, reminder_email_body: 5000,
  thanks_email_subject: 200, thanks_email_body: 5000, estimate_email_subject: 200, estimate_email_body: 5000,
};
const REQUIRED = new Set<keyof BillingSettings>([
  "tax_name", "tax2_name", "invoice_email_subject", "invoice_email_body", "reminder_email_subject", "reminder_email_body",
  "thanks_email_subject", "thanks_email_body", "estimate_email_subject", "estimate_email_body",
]);

/** Saves some settings. Owner and admin. */
export async function saveBillingSettings(c: BillingCtx, patch: Partial<BillingSettings>): Promise<Res> {
  const row: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch) as [keyof BillingSettings, unknown][]) {
    if (!(k in DEFAULT_SETTINGS)) return { ok: false, error: "That setting does not exist." };
    const limit = TEXT_LIMITS[k];
    if (limit !== undefined) {
      if (typeof v !== "string" || v.length > limit) return { ok: false, error: `Keep it under ${limit.toLocaleString("en-US")} characters.` };
      if (REQUIRED.has(k) && v.trim() === "") return { ok: false, error: "This field cannot be empty." };
      if (/_email_/.test(k)) {
        const unknown = unknownPlaceholders(v);
        if (unknown.length) return { ok: false, error: `${unknown.join(", ")} is not a placeholder. Use the ones listed under the field.` };
      }
      row[k] = k.endsWith("prefix") ? v.trim() : v;
      continue;
    }
    if (k === "invoice_next_number" || k === "estimate_next_number") {
      if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > 999_999_999) return { ok: false, error: "Enter a whole number from 1." };
    } else if (k === "tax_percent" || k === "tax2_percent") {
      if (v !== null && (typeof v !== "number" || v < 0 || v > 100)) return { ok: false, error: "Enter a percent from 0 to 100." };
    } else if (k === "payment_term") {
      if (!["upon_receipt", "net_15", "net_30", "net_45", "net_60"].includes(v as string)) return { ok: false, error: "Choose a payment term." };
    } else if (k === "payment_url") {
      if (v !== null && (typeof v !== "string" || !/^https:\/\/\S+$/.test(v) || v.length > 500)) return { ok: false, error: "Enter a web address that starts with https://." };
    } else if (k === "currency") {
      if (typeof v !== "string" || !/^[A-Z]{3}$/.test(v)) return { ok: false, error: "Choose a currency." };
    } else if (k === "daily_send_limit") {
      if (!Number.isInteger(v) || (v as number) < 0 || (v as number) > 500) return { ok: false, error: "Enter a number from 0 to 500." };
    } else if (k === "compound_tax" || k === "managers_read_documents") {
      if (typeof v !== "boolean") return { ok: false, error: "Choose on or off." };
    }
    row[k] = v;
  }
  if (Object.keys(row).length === 0) return { ok: true };
  await ensureBillingSetup(c.db, c.workspaceId);
  const { data, error } = await c.db.from("workspace_billing_settings").update(row).eq("workspace_id", c.workspaceId).select("workspace_id");
  if (error) return { ok: false, error: billingDbMessage(error) };
  if (!data?.length) return { ok: false, error: "Only an owner or admin can change these settings." };
  return { ok: true };
}

/** Turns modules on or off. Owner and admin; the database checks the role too. */
export async function setModules(c: BillingCtx, patch: Partial<Record<ModuleKey, boolean>>): Promise<Res> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const row: Record<string, boolean> = {};
  for (const m of MODULES) {
    const v = patch[m.key];
    if (v === undefined) continue;
    if (typeof v !== "boolean") return { ok: false, error: "Choose on or off." };
    row[`${m.key}_enabled`] = v;
  }
  if (!Object.keys(row).length) return { ok: true };
  if (c.role !== "owner" && c.role !== "admin") return { ok: false, error: "Only an owner or admin can turn modules on or off." };
  const { data, error } = await c.db.from("workspaces").update(row).eq("id", c.workspaceId).select("id");
  if (error) return { ok: false, error: billingDbMessage(error) };
  if (!data?.length) return { ok: false, error: "Only an owner or admin can turn modules on or off." };
  if (Object.values(row).some(Boolean)) await ensureBillingSetup(c.db, c.workspaceId);
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------------------------

export type ItemCategory = { id: string; name: string; for_invoices: boolean; for_estimates: boolean; use_for_time: boolean; use_for_expenses: boolean; archived_at: string | null };
export type ExpenseCategory = { id: string; name: string; unit_name: string | null; unit_price_cents: number | null; archived_at: string | null };

export async function listItemCategories(c: BillingCtx): Promise<ItemCategory[]> {
  const { data } = await c.db.from("item_categories").select("id, name, for_invoices, for_estimates, use_for_time, use_for_expenses, archived_at").eq("workspace_id", c.workspaceId).order("name");
  return (data ?? []) as ItemCategory[];
}

export async function listExpenseCategories(c: BillingCtx): Promise<ExpenseCategory[]> {
  const { data } = await c.db.from("expense_categories").select("id, name, unit_name, unit_price_cents, archived_at").eq("workspace_id", c.workspaceId).order("name");
  return ((data ?? []) as ExpenseCategory[]).map((x) => ({ ...x, unit_price_cents: x.unit_price_cents === null ? null : Number(x.unit_price_cents) }));
}

function cleanCategoryName(name: unknown): string | null {
  const t = typeof name === "string" ? name.trim().replace(/\s+/g, " ") : "";
  return t.length >= 1 && t.length <= 100 ? t : null;
}

export async function saveItemCategory(c: BillingCtx, input: { id?: string; name: string; forInvoices?: boolean; forEstimates?: boolean; archived?: boolean }): Promise<Res<{ id: string }>> {
  const name = cleanCategoryName(input.name);
  if (!name) return { ok: false, error: "Enter a name under 100 characters." };
  const row: Record<string, unknown> = { name };
  if (input.forInvoices !== undefined) row.for_invoices = input.forInvoices;
  if (input.forEstimates !== undefined) row.for_estimates = input.forEstimates;
  if (input.archived !== undefined) row.archived_at = input.archived ? new Date().toISOString() : null;
  const q = input.id
    ? c.db.from("item_categories").update(row).eq("id", input.id).eq("workspace_id", c.workspaceId).select("id")
    : c.db.from("item_categories").insert({ ...row, workspace_id: c.workspaceId }).select("id");
  const { data, error } = await q;
  if (error) return { ok: false, error: error.code === "23505" ? "A category with that name exists." : billingDbMessage(error) };
  if (!data?.length) return { ok: false, error: "Only an owner or admin can change categories." };
  return { ok: true, id: data[0].id as string };
}

export async function saveExpenseCategory(
  c: BillingCtx,
  input: { id?: string; name: string; unitName?: string | null; unitPriceCents?: number | null; archived?: boolean },
): Promise<Res<{ id: string }>> {
  const name = cleanCategoryName(input.name);
  if (!name) return { ok: false, error: "Enter a name under 100 characters." };
  const unit = input.unitName?.trim() || null;
  if (unit && unit.length > 30) return { ok: false, error: "Keep the unit under 30 characters." };
  if ((unit === null) !== (input.unitPriceCents === null || input.unitPriceCents === undefined)) {
    return { ok: false, error: "Enter both a unit and a price per unit, or neither." };
  }
  if (input.unitPriceCents != null && !(input.unitPriceCents >= 0 && input.unitPriceCents <= 100_000_000)) return { ok: false, error: "Enter a price per unit." };
  const row: Record<string, unknown> = { name, unit_name: unit, unit_price_cents: input.unitPriceCents ?? null };
  if (input.archived !== undefined) row.archived_at = input.archived ? new Date().toISOString() : null;
  const q = input.id
    ? c.db.from("expense_categories").update(row).eq("id", input.id).eq("workspace_id", c.workspaceId).select("id")
    : c.db.from("expense_categories").insert({ ...row, workspace_id: c.workspaceId }).select("id");
  const { data, error } = await q;
  if (error) return { ok: false, error: error.code === "23505" ? "A category with that name exists." : billingDbMessage(error) };
  if (!data?.length) return { ok: false, error: "Only an owner or admin can change categories." };
  return { ok: true, id: data[0].id as string };
}

// ---------------------------------------------------------------------------------------------
// Client contacts (no module needed)
// ---------------------------------------------------------------------------------------------

export type ClientContact = { id: string; client_id: string; name: string; email: string; title: string; phone: string };

export async function listContacts(db: SupabaseClient, workspaceId: string, clientId?: string): Promise<ClientContact[]> {
  let q = db.from("client_contacts").select("id, client_id, name, email, title, phone").eq("workspace_id", workspaceId).order("name");
  if (clientId) q = q.eq("client_id", clientId);
  const { data } = await q;
  return (data ?? []) as ClientContact[];
}

const EMAIL = /^[^@\s<>",;()[\]\\]+@[^@\s<>",;()[\]\\]+\.[^@\s<>",;()[\]\\]+$/;

export function contactError(c: { name: string; email: string; title?: string; phone?: string }): string | null {
  const email = c.email?.trim() ?? "";
  if (!EMAIL.test(email) || email.length > 254) return "Enter an email address.";
  if ((c.name ?? "").length > 200 || (c.title ?? "").length > 200) return "Keep names and titles under 200 characters.";
  if ((c.phone ?? "").length > 50) return "Keep the phone number under 50 characters.";
  return null;
}
