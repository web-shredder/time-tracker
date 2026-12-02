import type { SupabaseClient } from "@supabase/supabase-js";
import { timeLines, type DraftLine } from "@/domain/invoices/lines";
import { renderDocumentPdf } from "@/server/documents/pdf";

// Writes invented invoices, estimates and expenses with the secret key, for the seeds only: the
// e2e workspace (scripts/seed-dev.ts) and the public demo (src/server/demo/billing.ts). It sends
// nothing and adds no invoice messages: an invoice is marked sent by setting its state directly, as
// a person who sent it another way would. No "server-only" import, so the seed script can use it.

type Db = SupabaseClient;

export function must<T>(res: { data: T; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`Could not ${what}: ${res.error.message}`);
  return res.data;
}

const DEFAULT_EXPENSE_CATEGORIES = ["Advertising and media", "Contractors", "Lodging", "Meals", "Printing and supplies", "Software and subscriptions", "Stock images and fonts", "Travel", "Other"];

/** Turns Invoices, Estimates and Expenses on, and adds the default categories when the workspace has none. */
export async function turnOnBilling(db: Db, wsId: string): Promise<void> {
  must(await db.from("workspaces").update({ invoices_enabled: true, estimates_enabled: true, expenses_enabled: true }).eq("id", wsId), "turn the modules on");
  // The default categories, when the workspace has none yet (a person turning a module on adds them too).
  const haveItems = must(await db.from("item_categories").select("id").eq("workspace_id", wsId).limit(1), "read item categories");
  if (!haveItems?.length) {
    must(await db.from("item_categories").insert([{ workspace_id: wsId, name: "Service", use_for_time: true }, { workspace_id: wsId, name: "Product" }, { workspace_id: wsId, name: "Expense", use_for_expenses: true }]), "item categories");
  }
  const haveExpenseCats = must(await db.from("expense_categories").select("id").eq("workspace_id", wsId).limit(1), "read expense categories");
  if (!haveExpenseCats?.length) {
    must(
      await db.from("expense_categories").insert([...DEFAULT_EXPENSE_CATEGORIES.map((name) => ({ workspace_id: wsId, name })), { workspace_id: wsId, name: "Mileage", unit_name: "mile", unit_price_cents: 70 }]),
      "expense categories",
    );
  }
}

/**
 * Removes what an earlier run made: schedules, expenses, invoices, estimates and contacts.
 * Deleting invoices releases their entries and takes their invoiced amounts out of the project
 * months (app.sync_invoiced), so typed billed amounts can be replaced after this.
 */
export async function clearBilling(db: Db, wsId: string): Promise<void> {
  must(await db.from("recurring_invoices").delete().eq("workspace_id", wsId), "clear schedules");
  must(await db.from("expenses").delete().eq("workspace_id", wsId), "clear expenses");
  must(await db.from("invoices").delete().eq("workspace_id", wsId), "clear invoices");
  must(await db.from("estimates").delete().eq("workspace_id", wsId), "clear estimates");
  must(await db.from("client_contacts").delete().eq("workspace_id", wsId), "clear contacts");
}

export type Category = { id: string; name: string };

/** A line: kind is an item category (Service when left out); project and month count it as revenue. */
export type SampleLine = {
  kind?: Category;
  description: string;
  quantity: string;
  price: string;
  projectId?: string;
  month?: string;
  taxed?: boolean;
  source?: "manual" | "time" | "expense" | "retainer" | "overage" | "fixed_fee" | "estimate";
};

export type SampleInvoice = {
  clientId: string;
  issue: string;
  due: string;
  subject: string;
  lines: SampleLine[];
  discount?: number;
  tax?: number;
  po?: string;
  periodStart?: string;
  periodEnd?: string;
  kind?: string;
  notes?: string;
};

/** Writers bound to one workspace. */
export async function sampleWriter(db: Db, wsId: string) {
  const cats = must(await db.from("item_categories").select("id, name").eq("workspace_id", wsId), "read item categories") as Category[];
  const category = (name: string) => cats.find((c) => c.name === name);
  const service = category("Service");

  async function invoice(o: SampleInvoice): Promise<{ id: string; number: string; lineIds: string[] }> {
    const inv = must(
      await db
        .from("invoices")
        .insert({
          workspace_id: wsId, client_id: o.clientId, number: "", issue_date: o.issue, due_date: o.due, payment_term: "net_30", subject: o.subject,
          notes: o.notes ?? "Thank you for your business.", discount_percent: o.discount ?? null, tax_percent: o.tax ?? null, purchase_order: o.po ?? "",
          period_start: o.periodStart ?? null, period_end: o.periodEnd ?? null, kind: o.kind ?? "free_form",
        })
        .select("id, number")
        .single(),
      `invoice ${o.subject}`,
    ) as { id: string; number: string };
    const lineIds: string[] = [];
    for (const [i, l] of o.lines.entries()) {
      const row = must(
        await db
          .from("invoice_line_items")
          .insert({
            workspace_id: wsId, invoice_id: inv.id, position: i, category_id: (l.kind ?? service)?.id ?? null, kind: (l.kind ?? service)?.name ?? "Service",
            description: l.description, quantity: l.quantity, unit_price_cents: l.price, taxed: l.taxed ?? false,
            project_id: l.projectId ?? null, revenue_month: l.projectId ? (l.month ?? `${o.issue.slice(0, 7)}-01`) : null,
            ...(l.source ? { source: l.source } : {}),
          })
          .select("id")
          .single(),
        `line ${l.description}`,
      ) as { id: string };
      lineIds.push(row.id);
    }
    return { id: inv.id, number: inv.number, lineIds };
  }

  /** Marks an invoice sent without a message: the state and the time only. */
  async function markSent(id: string, sentAt: Date): Promise<void> {
    must(await db.from("invoices").update({ state: "open", sent_at: sentAt.toISOString() }).eq("id", id), "send");
  }

  async function pay(id: string, cents: number, date: string, note = ""): Promise<void> {
    must(await db.from("invoice_payments").insert({ workspace_id: wsId, invoice_id: id, amount_cents: cents, paid_date: date, note }), "payment");
  }

  /** The invoice's total, as the database computed it from its lines. */
  async function totalOf(id: string): Promise<number> {
    const row = must(await db.from("invoices").select("total_cents").eq("id", id).single(), "read the invoice total") as { total_cents: number };
    return Number(row.total_cents);
  }

  async function writeOff(id: string): Promise<void> {
    must(await db.from("invoices").update({ state: "closed" }).eq("id", id), "write off");
  }

  async function estimate(o: { clientId: string; subject: string; lines: SampleLine[]; state: "draft" | "sent" | "accepted" | "declined"; by?: string; issue: string; notes?: string }): Promise<string> {
    const est = must(
      await db.from("estimates").insert({ workspace_id: wsId, client_id: o.clientId, number: "", issue_date: o.issue, subject: o.subject, notes: o.notes ?? "Valid for 30 days." }).select("id").single(),
      `estimate ${o.subject}`,
    ) as { id: string };
    must(
      await db.from("estimate_line_items").insert(
        o.lines.map((l, i) => ({ workspace_id: wsId, estimate_id: est.id, position: i, category_id: (l.kind ?? service)?.id ?? null, kind: (l.kind ?? service)?.name ?? "Service", description: l.description, quantity: l.quantity, unit_price_cents: l.price })),
      ),
      "estimate lines",
    );
    if (o.state !== "draft") must(await db.from("estimates").update({ state: "sent" }).eq("id", est.id), "estimate sent");
    if (o.state === "accepted" || o.state === "declined") must(await db.from("estimates").update({ state: o.state, decided_by_name: o.by }).eq("id", est.id), `estimate ${o.state}`);
    return est.id;
  }

  /**
   * A project's billable entries in a date range, grouped into invoice lines as the From tracked
   * time screen does (by task, one month).
   */
  async function billableTime(projectId: string, projectName: string, from: string, to: string): Promise<DraftLine[]> {
    const { data, error } = await db
      .from("time_entries")
      .select("id, entry_date, minutes, note, project_id, task:tasks!time_entries_workspace_id_task_id_fkey(name), member:members!time_entries_workspace_id_member_id_fkey(name), money:time_entry_money(billable_rate_cents)")
      .eq("project_id", projectId)
      .eq("billable", true)
      .gte("entry_date", from)
      .lte("entry_date", to);
    if (error) throw new Error(`Could not read the ${projectName} entries: ${error.message}`);
    type E = { id: string; entry_date: string; minutes: number; note: string; project_id: string; task: { name: string }; member: { name: string }; money: { billable_rate_cents: number } | null };
    const entries = ((data ?? []) as unknown as E[]).map((e) => ({ id: e.id, projectId: e.project_id, projectName, taskName: e.task.name, personName: e.member.name, date: e.entry_date, minutes: e.minutes, rateCents: e.money?.billable_rate_cents ?? 0, note: e.note }));
    return timeLines(entries, "task", false);
  }

  /** Marks the entries of time lines as billed on the invoice's matching lines (same order, from the first). */
  async function billEntries(invoice: { id: string; lineIds: string[] }, lines: DraftLine[]): Promise<number> {
    const links = lines.flatMap((l, i) => l.entryIds.map((entry_id) => ({ entry_id, workspace_id: wsId, invoice_id: invoice.id, line_item_id: invoice.lineIds[i] })));
    if (links.length) must(await db.from("invoice_time_entries").insert(links), "bill the entries");
    return links.length;
  }

  return { category, service, invoice, markSent, pay, totalOf, writeOff, estimate, billableTime, billEntries };
}

/** An invented receipt as a one-page PDF, drawn with the invoice PDF's own renderer. */
export async function samplePdfReceipt(o: { vendor: string; subject: string; date: string; line: string; cents: number }): Promise<Uint8Array> {
  return renderDocumentPdf({
    kind: "invoice", id: "r", number: "R-0000", purchase_order: "", subject: o.subject, notes: "Paid by card.", issue_date: o.date,
    currency: "USD", tax_percent: null, tax2_percent: null, discount_percent: null, subtotal_cents: o.cents, discount_cents: 0, tax_cents: 0, tax2_cents: 0, total_cents: o.cents,
    state: "paid", sent_at: null, token: "", lines: [{ kind: "Fare", description: o.line, quantity: "2", unit_price_cents: String(o.cents / 2), amount_cents: o.cents, taxed: false, taxed2: false }],
    workspace: { id: "x", name: o.vendor, logo_path: null }, settings: null, client: { id: "y", name: "Traveler", logo_path: null },
  });
}
