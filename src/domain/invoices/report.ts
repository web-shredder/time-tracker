// The Invoices report: invoiced, collected and outstanding by month and by client, and the
// average days to pay. Pure; the server reads sent invoices (open, paid, written off) and their
// payments.
//
//   invoiced     the totals of invoices issued in the month (drafts never count)
//   collected    the payments dated in the month (cash received, whatever month the invoice is)
//   outstanding  what is still due today on the invoices issued in the month
//   written off  what was not collected on written-off invoices issued in the month
//   days to pay  for each paid invoice, the days from its issue date to its last payment; the
//                average of those, over the invoices issued in the range

import { daysBetween } from "./dates";

export type ReportInvoice = {
  id: string;
  clientId: string;
  clientName: string;
  issueDate: string;
  state: "open" | "paid" | "closed";
  totalCents: number;
  dueCents: number;
  paidDate: string | null;
};

export type ReportPayment = { invoiceId: string; amountCents: number; paidDate: string };

export type ReportRow = {
  key: string;
  label: string;
  invoicedCents: number;
  collectedCents: number;
  outstandingCents: number;
  writtenOffCents: number;
  /** Average days to pay of the paid invoices in the row, or null without any. */
  daysToPay: number | null;
  invoices: number;
};

const monthKey = (d: string) => `${d.slice(0, 7)}-01`;

function blank(key: string, label: string): ReportRow & { payDays: number[] } {
  return { key, label, invoicedCents: 0, collectedCents: 0, outstandingCents: 0, writtenOffCents: 0, daysToPay: null, invoices: 0, payDays: [] };
}

function finish(rows: (ReportRow & { payDays: number[] })[]): ReportRow[] {
  return rows.map(({ payDays, ...r }) => ({ ...r, daysToPay: payDays.length ? Math.round((payDays.reduce((a, b) => a + b, 0) / payDays.length) * 10) / 10 : null }));
}

/** By month of the range (oldest first, every month listed), and by client (largest invoiced first). */
export function invoiceReport(input: { invoices: ReportInvoice[]; payments: ReportPayment[]; months: string[] }): { months: ReportRow[]; clients: ReportRow[]; total: ReportRow } {
  const monthRows = new Map(input.months.map((m) => [m, blank(m, m)]));
  const clientRows = new Map<string, ReturnType<typeof blank>>();
  const total = blank("total", "Total");
  const inRange = new Set(input.months);
  const byId = new Map(input.invoices.map((i) => [i.id, i]));
  for (const i of input.invoices) {
    const m = monthKey(i.issueDate);
    if (!inRange.has(m)) continue;
    const c = clientRows.get(i.clientId) ?? blank(i.clientId, i.clientName);
    clientRows.set(i.clientId, c);
    for (const r of [monthRows.get(m)!, c, total]) {
      r.invoices += 1;
      r.invoicedCents += i.totalCents;
      if (i.state === "open") r.outstandingCents += i.dueCents;
      if (i.state === "closed") r.writtenOffCents += i.dueCents;
      if (i.state === "paid" && i.paidDate) r.payDays.push(Math.max(0, daysBetween(i.issueDate, i.paidDate)));
    }
  }
  for (const p of input.payments) {
    const m = monthKey(p.paidDate);
    const inv = byId.get(p.invoiceId);
    if (inRange.has(m)) {
      monthRows.get(m)!.collectedCents += p.amountCents;
      total.collectedCents += p.amountCents;
      if (inv) {
        const c = clientRows.get(inv.clientId) ?? blank(inv.clientId, inv.clientName);
        clientRows.set(inv.clientId, c);
        c.collectedCents += p.amountCents;
      }
    }
  }
  return {
    months: finish([...monthRows.values()]),
    clients: finish([...clientRows.values()]).sort((a, b) => b.invoicedCents - a.invoicedCents || a.label.localeCompare(b.label)),
    total: finish([total])[0],
  };
}
