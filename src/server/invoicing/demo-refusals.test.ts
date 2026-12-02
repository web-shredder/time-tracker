import { describe, expect, it, vi } from "vitest";

// On a request for the public demo, each invoicing action that writes, uploads, sends email or
// uses the secret key refuses before it reads the session or the database.

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ refresh: () => undefined }));
vi.mock("@/lib/demo/request", () => ({ isDemoRequest: async () => true, DEMO_READ_ONLY: "The demo is read-only." }));
const touched: string[] = [];
vi.mock("@/lib/session", () => ({
  requireMember: async () => {
    touched.push("session");
    throw new Error("the session was read");
  },
  getSession: async () => null,
}));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => {
    touched.push("database");
    throw new Error("the database was reached");
  },
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceSupabase: () => {
    touched.push("secret key");
    throw new Error("the secret key was used");
  },
}));

import * as actions from "./actions";

const id = "00000000-0000-4000-8000-0000000000aa";

describe("public demo", () => {
  it("refuses every write action of invoices, estimates and expenses", async () => {
    const calls: [string, () => Promise<{ ok: boolean; error?: string }>][] = [
      ["setWorkspaceModules", () => actions.setWorkspaceModules("demo", { invoices: true })],
      ["saveBillingSettingsAction", () => actions.saveBillingSettingsAction("demo", { invoice_prefix: "X" })],
      ["saveClientContact", () => actions.saveClientContact("demo", { clientId: id, name: "A", email: "a@example.com" })],
      ["createInvoiceAction", () => actions.createInvoiceAction("demo", { clientId: id, issueDate: "2026-12-01" })],
      ["sendDocumentAction", () => actions.sendDocumentAction("demo", { kind: "invoice", id, recipients: [{ email: "a@example.com" }], subject: "s", body: "b", attachPdf: true, sendMeACopy: false })],
      ["rotateLinkAction", () => actions.rotateLinkAction("demo", "invoice", id)],
      ["recordPaymentAction", () => actions.recordPaymentAction("demo", id, { amountCents: 100, paidDate: "2026-12-01" })],
      ["deletePaymentAction", () => actions.deletePaymentAction("demo", id)],
      ["invoiceStateAction", () => actions.invoiceStateAction("demo", id, "write_off")],
      ["convertEstimateAction", () => actions.convertEstimateAction("demo", id, { issueDate: "2026-12-01" })],
      ["createExpenseAction", () => actions.createExpenseAction("demo", { projectId: id, categoryId: id, spentDate: "2026-12-01", amountCents: 1 })],
      ["receiptUploadAction", () => actions.receiptUploadAction("demo", id, { type: "image/png", size: 10 })],
      ["attachReceiptAction", () => actions.attachReceiptAction("demo", id, `${id}/${id}.png`, "r.png")],
      ["removeReceiptAction", () => actions.removeReceiptAction("demo", id)],
      ["deleteExpenseAction", () => actions.deleteExpenseAction("demo", id)],
      ["saveRecurringAction", () => actions.saveRecurringAction("demo", { clientId: id, mode: "retainer", projectId: id, frequency: "monthly", anchorOn: "2026-12-01", autoSend: false, recipients: [] })],
      ["addExpenseByNameAction", () => actions.addExpenseByNameAction("demo", { projectId: id, category: "Travel", date: "2026-12-01", amountCents: 1, units: null, notes: "" })],
      ["draftInvoiceForClientAction", () => actions.draftInvoiceForClientAction("demo", { clientId: id, from: "2026-11-01", to: "2026-11-30" })],
    ];
    for (const [name, call] of calls) {
      const r = await call();
      expect(r, name).toEqual({ ok: false, error: "The demo is read-only." });
    }
    expect(touched).toEqual([]);
  });
});
