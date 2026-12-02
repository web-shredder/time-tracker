import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import type { SupabaseClient } from "@supabase/supabase-js";
import { runInvoiceJob } from "./recurring";

// The daily invoices job reads only workspaces with Invoices on: the query asks the database for
// invoices_enabled = true and no scheduled deletion, and nothing else is read without one.

function fakeService() {
  const calls: string[] = [];
  const chain = (table: string) => {
    const q: Record<string, unknown> = {};
    const filters: string[] = [];
    const self = new Proxy(q, {
      get(_t, prop: string) {
        if (prop === "then") {
          calls.push(`${table}:${filters.join(",")}`);
          return (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
        }
        return (...args: unknown[]) => {
          if (prop !== "select") filters.push(`${prop}(${args.map(String).join("=")})`);
          return self;
        };
      },
    });
    return self;
  };
  return {
    calls,
    client: { from: (t: string) => chain(t), rpc: async (fn: string) => { calls.push(`rpc:${fn}`); return { data: [], error: null }; } } as unknown as SupabaseClient,
  };
}

describe("invoices job", () => {
  it("asks only for workspaces with Invoices on, not being deleted and not the public demo, and reads nothing else when there are none", async () => {
    const f = fakeService();
    const lines = await runInvoiceJob(f.client, { origin: "https://app.example.com", renderPdf: async () => new Uint8Array() });
    expect(lines).toEqual([]);
    expect(f.calls).toContain("workspaces:eq(invoices_enabled=true),is(deletion_due_at=null),eq(public_demo=false)");
    expect(f.calls.filter((c) => c.startsWith("recurring_invoices") || c === "rpc:due_invoice_messages")).toEqual([]);
  });
});
