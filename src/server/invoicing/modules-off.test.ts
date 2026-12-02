import { beforeEach, describe, expect, it, vi } from "vitest";

// With a module off, its pages answer with the app's not-found page and its server actions refuse
// before touching the database. With it on, they reach the database. The session and the
// database are fakes: the workspace row says which modules are on.

let modules = { invoices_enabled: false, estimates_enabled: false, expenses_enabled: false };
const writes: string[] = [];

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ refresh: () => undefined }));
vi.mock("@/lib/demo/request", () => ({ isDemoRequest: async () => false, DEMO_READ_ONLY: "The demo is read-only." }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/lib/session", () => ({
  requireMember: async () => ({ workspaceId: "00000000-0000-4000-8000-000000000001", slug: "w", name: "W", memberId: "00000000-0000-4000-8000-000000000002", role: "owner" }),
  getSession: async () => ({ email: "owner@example.com" }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => {
    const chain = (table: string) => {
      const self: Record<string, unknown> = new Proxy({}, {
        get(_t, prop: string) {
          if (prop === "maybeSingle" || prop === "single") return async () => ({ data: table === "workspaces" ? modules : prop === "single" ? { id: "x" } : null, error: null });
          if (prop === "then") return (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
          if (prop === "insert" || prop === "update" || prop === "delete") {
            writes.push(`${table}.${prop}`);
          }
          return () => self;
        },
      });
      return self;
    };
    return {
      from: chain,
      rpc: async (fn: string) => {
        writes.push(`rpc.${fn}`);
        return { data: null, error: { message: "stop here", code: "XX000" } };
      },
    };
  },
}));

import { billingContext, modulePage } from "./context";
import {
  createEstimateAction,
  createExpenseAction,
  createFromTimeAction,
  createInvoiceAction,
  deleteInvoiceAction,
  recordPaymentAction,
  saveBillingSettingsAction,
  sendDocumentAction,
} from "./actions";

const id = "00000000-0000-4000-8000-0000000000aa";

beforeEach(() => {
  writes.length = 0;
});

describe("modules off", () => {
  beforeEach(() => {
    modules = { invoices_enabled: false, estimates_enabled: false, expenses_enabled: false };
  });

  it("answers each module page with not found", async () => {
    for (const m of ["invoices", "estimates", "expenses"] as const) {
      await expect(modulePage("w", m)).rejects.toThrow("NEXT_NOT_FOUND");
    }
  });

  it("refuses each module's server functions without writing", async () => {
    const results = await Promise.all([
      createInvoiceAction("w", { clientId: id, issueDate: "2026-12-01" }),
      createFromTimeAction("w", { clientId: id, projectIds: [id], from: "2026-11-01", to: "2026-11-30", timeGroup: "task", expenseGroup: "category", includeTime: true, includeExpenses: false, issueDate: "2026-12-01" }),
      deleteInvoiceAction("w", id),
      recordPaymentAction("w", id, { amountCents: 100, paidDate: "2026-12-01" }),
      sendDocumentAction("w", { kind: "invoice", id, recipients: [{ email: "a@example.com" }], subject: "s", body: "b", attachPdf: false, sendMeACopy: false }),
      createEstimateAction("w", { clientId: id, issueDate: "2026-12-01" }),
      createExpenseAction("w", { projectId: id, categoryId: id, spentDate: "2026-12-01", amountCents: 100 }),
    ]);
    for (const r of results) {
      expect(r.ok).toBe(false);
      expect(!r.ok && r.error).toMatch(/are off in this workspace/);
    }
    expect(writes).toEqual([]);
    expect((await billingContext("w", "invoices")).ok).toBe(false);
  });
});

describe("modules on", () => {
  beforeEach(() => {
    modules = { invoices_enabled: true, estimates_enabled: true, expenses_enabled: true };
  });

  it("opens the pages and lets the functions reach the database", async () => {
    for (const m of ["invoices", "estimates", "expenses"] as const) {
      await expect(modulePage("w", m)).resolves.toMatchObject({ workspaceId: expect.any(String) });
    }
    await deleteInvoiceAction("w", id);
    expect(writes).toContain("rpc.delete_invoice");
    writes.length = 0;
    await createExpenseAction("w", { projectId: id, categoryId: id, spentDate: "2026-12-01", amountCents: 100 });
    expect(writes).toContain("expenses.insert");
    const settings = await saveBillingSettingsAction("w", { invoice_prefix: "INV-" });
    expect(settings.ok).toBe(false); // the fake update returns no row
  });
});
