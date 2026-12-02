import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { todayIn } from "@/domain/week";
import { modulePage } from "@/server/invoicing/context";
import { listEstimates } from "@/server/invoicing/estimates";
import { canReadDocuments } from "@/server/invoicing/nav";
import { loadDocClients } from "@/server/invoicing/pages";
import { loadBillingSettings } from "@/server/invoicing/settings";
import { logoUrl } from "@/server/logos/url";
import { loadWorkspace } from "@/server/time-data";
import { EstimatesScreen, type EstimateListRow } from "./EstimatesScreen";

export const metadata: Metadata = { title: "Estimates" };

// Reads the session, so the page renders per request.
export const instant = false;

export default async function EstimatesPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const c = await modulePage(slug, "estimates", "manager");
  if (!(await canReadDocuments(c.db, c.workspaceId, c.role))) notFound();
  const [list, ws, clients, settings] = await Promise.all([
    listEstimates(c, { state: "all" }),
    loadWorkspace(c.db, c.workspaceId),
    loadDocClients(c.db, c.workspaceId),
    loadBillingSettings(c),
  ]);
  if (!list.ok) throw new Error(list.error);

  // The numbers of the invoices made from accepted estimates.
  const invoiceIds = [...new Set(list.estimates.map((e) => e.invoice_id).filter((id): id is string => Boolean(id)))];
  const invoiceNumbers = new Map<string, string>();
  if (invoiceIds.length) {
    const { data } = await c.db.from("invoices").select("id, number").eq("workspace_id", c.workspaceId).in("id", invoiceIds);
    for (const r of data ?? []) invoiceNumbers.set(r.id as string, r.number as string);
  }

  const rows: EstimateListRow[] = list.estimates.map((e) => ({
    id: e.id,
    number: e.number,
    clientId: e.client_id,
    clientName: e.client_name,
    clientLogoUrl: logoUrl(e.client_logo_path),
    subject: e.subject,
    purchaseOrder: e.purchase_order,
    issueDate: e.issue_date,
    state: e.state,
    totalCents: e.total_cents,
    currency: e.currency,
    invoiceId: e.invoice_id,
    invoiceNumber: e.invoice_id ? (invoiceNumbers.get(e.invoice_id) ?? null) : null,
  }));

  return (
    <EstimatesScreen
      slug={slug}
      today={todayIn(ws.timezone)}
      canEdit={c.role === "owner" || c.role === "admin"}
      invoicesOn={c.modules.invoices}
      currency={settings.currency}
      rows={rows}
      clients={clients}
    />
  );
}
