import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { todayIn } from "@/domain/week";
import { logoUrl } from "@/server/logos/url";
import { modulePage } from "@/server/invoicing/context";
import { listInvoices, loadUninvoiced } from "@/server/invoicing/invoices";
import { canReadDocuments } from "@/server/invoicing/nav";
import { loadDocClients, loadDocProjects } from "@/server/invoicing/pages";
import { listRecurring } from "@/server/invoicing/recurring";
import { loadWorkspace } from "@/server/time-data";
import { InvoicesScreen } from "./InvoicesScreen";

export const metadata: Metadata = { title: "Invoices" };

// Reads the session, so the page renders per request.
export const instant = false;

/** Owners and admins; a manager when the workspace lets managers read invoices. 404 while Invoices is off. */
export default async function InvoicesPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const c = await modulePage(slug, "invoices", "manager");
  if (!(await canReadDocuments(c.db, c.workspaceId, c.role))) notFound();
  const ws = await loadWorkspace(c.db, c.workspaceId);
  const today = todayIn(ws.timezone);
  const admin = c.role === "owner" || c.role === "admin";
  const [list, uninvoiced, recurring, clients, projects] = await Promise.all([
    listInvoices(c, {}, today),
    admin ? loadUninvoiced(c, today) : Promise.resolve({ ok: true as const, rows: [] }),
    admin ? listRecurring(c) : Promise.resolve([]),
    loadDocClients(c.db, c.workspaceId),
    loadDocProjects(c.db, c.workspaceId),
  ]);
  if (!list.ok) throw new Error(list.error);
  return (
    <InvoicesScreen
      slug={slug}
      today={today}
      canEdit={admin}
      invoices={list.invoices.map((i) => ({ ...i, clientLogoUrl: logoUrl(i.client_logo_path) }))}
      uninvoiced={uninvoiced.ok ? uninvoiced.rows.map((r) => ({ ...r, clientLogoUrl: logoUrl(r.clientLogoPath) })) : []}
      recurring={recurring}
      clients={clients}
      projects={projects}
      expensesOn={c.modules.expenses}
    />
  );
}
