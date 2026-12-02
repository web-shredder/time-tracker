import type { Metadata } from "next";
import { addMonths, monthOf, monthsBetween } from "@/domain/reports/dates";
import { invoiceReport, type ReportInvoice, type ReportPayment } from "@/domain/invoices/report";
import { todayIn } from "@/domain/week";
import { monthStart } from "@/server/act";
import { modulePage } from "@/server/invoicing/context";
import { loadWorkspace } from "@/server/time-data";
import { param } from "../_parts/format";
import { ReportError } from "../_parts/states";
import { InvoicesReport } from "./InvoicesReport";

export const metadata: Metadata = { title: "Invoices report" };

export const instant = false;

/** Invoiced, collected and outstanding by month and by client: owner and admin, with Invoices on. */
export default async function InvoicesReportPage({ params, searchParams }: PageProps<"/w/[slug]/reports/invoices">) {
  const { slug } = await params;
  const query = await searchParams;
  const ctx = await modulePage(slug, "invoices", "admin");
  const ws = await loadWorkspace(ctx.db, ctx.workspaceId);
  const today = todayIn(ws.timezone);
  const current = monthOf(today);
  const fromMonth = monthStart(param(query.from)) ?? addMonths(current, -5);
  const toMonth = monthStart(param(query.to)) ?? current;
  const months = monthsBetween(fromMonth, toMonth);
  const end = `${toMonth.slice(0, 7)}-31`;
  const [inv, pays] = await Promise.all([
    ctx.db
      .from("invoices")
      .select("id, client_id, issue_date, state, total_cents, due_cents, paid_date, currency, client:clients!inner(name)")
      .eq("workspace_id", ctx.workspaceId)
      .neq("state", "draft")
      .lte("issue_date", end)
      .limit(10000),
    ctx.db.from("invoice_payments").select("invoice_id, amount_cents, paid_date").eq("workspace_id", ctx.workspaceId).gte("paid_date", fromMonth).lte("paid_date", end).limit(20000),
  ]);
  if (inv.error || pays.error) return <ReportError title="Invoices" message="The invoices report could not be loaded. Try again." />;
  type Row = { id: string; client_id: string; issue_date: string; state: ReportInvoice["state"]; total_cents: number; due_cents: number; paid_date: string | null; currency: string; client: { name: string } };
  const rows = (inv.data ?? []) as unknown as Row[];
  const invoices: ReportInvoice[] = rows.map((r) => ({ id: r.id, clientId: r.client_id, clientName: r.client.name, issueDate: r.issue_date, state: r.state, totalCents: Number(r.total_cents), dueCents: Number(r.due_cents), paidDate: r.paid_date }));
  const payments: ReportPayment[] = ((pays.data ?? []) as { invoice_id: string; amount_cents: number; paid_date: string }[]).map((p) => ({ invoiceId: p.invoice_id, amountCents: Number(p.amount_cents), paidDate: p.paid_date }));
  const report = invoiceReport({ invoices, payments, months });
  return <InvoicesReport fromMonth={fromMonth} toMonth={toMonth} today={today} currency={rows[0]?.currency ?? "USD"} report={report} />;
}
