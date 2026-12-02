import { describe, expect, it } from "vitest";
import { invoiceReport } from "./report";

describe("invoice report", () => {
  it("counts invoiced by issue month, collected by payment month, outstanding and days to pay", () => {
    const r = invoiceReport({
      months: ["2026-10-01", "2026-11-01"],
      invoices: [
        { id: "a", clientId: "c1", clientName: "Acme", issueDate: "2026-10-05", state: "paid", totalCents: 100_000, dueCents: 0, paidDate: "2026-11-04" },
        { id: "b", clientId: "c1", clientName: "Acme", issueDate: "2026-11-02", state: "open", totalCents: 50_000, dueCents: 20_000, paidDate: null },
        { id: "c", clientId: "c2", clientName: "Beta", issueDate: "2026-11-10", state: "closed", totalCents: 30_000, dueCents: 30_000, paidDate: null },
        { id: "d", clientId: "c2", clientName: "Beta", issueDate: "2026-11-01", state: "paid", totalCents: 10_000, dueCents: 0, paidDate: "2026-11-11" },
        { id: "old", clientId: "c2", clientName: "Beta", issueDate: "2026-08-01", state: "paid", totalCents: 99_999, dueCents: 0, paidDate: "2026-10-02" },
      ],
      payments: [
        { invoiceId: "a", amountCents: 100_000, paidDate: "2026-11-04" },
        { invoiceId: "b", amountCents: 30_000, paidDate: "2026-11-20" },
        { invoiceId: "d", amountCents: 10_000, paidDate: "2026-11-11" },
        { invoiceId: "old", amountCents: 99_999, paidDate: "2026-10-02" },
      ],
    });
    expect(r.months.map((m) => [m.key, m.invoicedCents, m.collectedCents, m.outstandingCents, m.writtenOffCents, m.daysToPay])).toEqual([
      ["2026-10-01", 100_000, 99_999, 0, 0, 30],
      ["2026-11-01", 90_000, 140_000, 20_000, 30_000, 10],
    ]);
    expect(r.total).toMatchObject({ invoicedCents: 190_000, collectedCents: 239_999, outstandingCents: 20_000, writtenOffCents: 30_000, daysToPay: 20, invoices: 4 });
    expect(r.clients.map((c) => [c.label, c.invoicedCents, c.collectedCents, c.daysToPay])).toEqual([
      ["Acme", 150_000, 130_000, 30],
      ["Beta", 40_000, 109_999, 10],
    ]);
  });
});
