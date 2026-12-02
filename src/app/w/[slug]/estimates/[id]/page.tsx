import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { todayIn } from "@/domain/week";
import { modulePage } from "@/server/invoicing/context";
import { getEstimate } from "@/server/invoicing/estimates";
import { canReadDocuments } from "@/server/invoicing/nav";
import { loadClientContacts, loadDocClients, loadDocHeader, loadDocMembers, loadDocProjects } from "@/server/invoicing/pages";
import { listItemCategories, loadBillingSettings } from "@/server/invoicing/settings";
import { loadWorkspace } from "@/server/time-data";
import { emailProviderConfigured } from "@/server/email/send";
import { EstimateScreen } from "./EstimateScreen";

export const metadata: Metadata = { title: "Estimate" };

// Reads the session, so the page renders per request.
export const instant = false;

export default async function EstimatePage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const c = await modulePage(slug, "estimates", "manager");
  if (!(await canReadDocuments(c.db, c.workspaceId, c.role))) notFound();
  const got = await getEstimate(c, id);
  if (!got.ok) notFound();
  const { detail } = got;
  const invoiceId = detail.estimate.invoice_id;
  const [ws, settings, categories, clients, projects, members, contacts, header, invoice] = await Promise.all([
    loadWorkspace(c.db, c.workspaceId),
    loadBillingSettings(c),
    listItemCategories(c),
    loadDocClients(c.db, c.workspaceId),
    loadDocProjects(c.db, c.workspaceId),
    loadDocMembers(c.db, c.workspaceId),
    loadClientContacts(c.db, c.workspaceId, detail.estimate.client_id),
    loadDocHeader(c.db, c.workspaceId),
    invoiceId ? c.db.from("invoices").select("id, number").eq("id", invoiceId).eq("workspace_id", c.workspaceId).maybeSingle() : null,
  ]);
  return (
    <EstimateScreen
      slug={slug}
      today={todayIn(ws.timezone)}
      timezone={ws.timezone}
      canEdit={c.role === "owner" || c.role === "admin"}
      detail={detail}
      settings={settings}
      categories={categories.filter((x) => x.for_estimates && !x.archived_at && !x.use_for_expenses).sort((a, b) => Number(b.use_for_time) - Number(a.use_for_time)).map((x) => ({ id: x.id, name: x.name }))}
      clients={clients}
      projects={projects}
      members={members}
      contacts={contacts}
      workspace={{ ...header, address: settings.address, taxId: settings.tax_id }}
      invoicesOn={c.modules.invoices}
      invoice={invoice?.data ? { id: invoice.data.id as string, number: invoice.data.number as string } : null}
      emailOn={emailProviderConfigured()}
    />
  );
}
