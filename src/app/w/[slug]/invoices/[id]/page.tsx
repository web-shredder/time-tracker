import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { todayIn } from "@/domain/week";
import { modulePage } from "@/server/invoicing/context";
import { getInvoice } from "@/server/invoicing/invoices";
import { canReadDocuments } from "@/server/invoicing/nav";
import { loadClientContacts, loadDocClients, loadDocHeader, loadDocMembers, loadDocProjects } from "@/server/invoicing/pages";
import { listItemCategories, loadBillingSettings } from "@/server/invoicing/settings";
import { loadWorkspace } from "@/server/time-data";
import { emailProviderConfigured } from "@/server/email/send";
import { InvoiceScreen } from "./InvoiceScreen";

export const metadata: Metadata = { title: "Invoice" };

// Reads the session, so the page renders per request.
export const instant = false;

export default async function InvoicePage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const c = await modulePage(slug, "invoices", "manager");
  if (!(await canReadDocuments(c.db, c.workspaceId, c.role))) notFound();
  const got = await getInvoice(c, id);
  if (!got.ok) notFound();
  const { detail } = got;
  const [ws, settings, categories, clients, projects, members, contacts, header] = await Promise.all([
    loadWorkspace(c.db, c.workspaceId),
    loadBillingSettings(c),
    listItemCategories(c),
    loadDocClients(c.db, c.workspaceId),
    loadDocProjects(c.db, c.workspaceId),
    loadDocMembers(c.db, c.workspaceId),
    loadClientContacts(c.db, c.workspaceId, detail.invoice.client_id),
    loadDocHeader(c.db, c.workspaceId),
  ]);
  return (
    <InvoiceScreen
      slug={slug}
      today={todayIn(ws.timezone)}
      canEdit={c.role === "owner" || c.role === "admin"}
      detail={detail}
      settings={settings}
      categories={categories.filter((x) => x.for_invoices && !x.archived_at).sort((a, b) => Number(b.use_for_time) - Number(a.use_for_time)).map((x) => ({ id: x.id, name: x.name }))}
      clients={clients}
      projects={projects}
      members={members}
      contacts={contacts}
      workspace={{ ...header, address: settings.address, taxId: settings.tax_id }}
      expensesOn={c.modules.expenses}
      emailOn={emailProviderConfigured()}
    />
  );
}
