import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { todayIn } from "@/domain/week";
import { modulePage } from "@/server/invoicing/context";
import { listInvoices } from "@/server/invoicing/invoices";
import { loadClientContacts, loadDocClients, loadDocProjects } from "@/server/invoicing/pages";
import { loadBillingSettings } from "@/server/invoicing/settings";
import { loadWorkspace } from "@/server/time-data";
import { NewInvoiceScreen } from "./NewInvoiceScreen";

export const metadata: Metadata = { title: "New invoice" };

// Reads the session, so the page renders per request.
export const instant = false;

/** Owners and admins, while Invoices is on. */
export default async function NewInvoicePage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const c = await modulePage(slug, "invoices", "admin");
  if (c.role !== "owner" && c.role !== "admin") notFound();
  const ws = await loadWorkspace(c.db, c.workspaceId);
  const [clients, projects, settings, contacts, invoices] = await Promise.all([
    loadDocClients(c.db, c.workspaceId),
    loadDocProjects(c.db, c.workspaceId),
    loadBillingSettings(c),
    loadClientContacts(c.db, c.workspaceId),
    listInvoices(c, {}),
  ]);
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  return (
    <NewInvoiceScreen
      slug={slug}
      today={todayIn(ws.timezone)}
      clients={clients}
      projects={projects.filter((p) => p.type !== "internal" && p.type !== "time_off")}
      paymentTerm={settings.payment_term}
      contacts={contacts}
      invoices={invoices.ok ? invoices.invoices.map((i) => ({ id: i.id, number: i.number, clientId: i.client_id, subject: i.subject })) : []}
      expensesOn={c.modules.expenses}
      initial={{ mode: one("mode"), client: one("client"), project: one("project"), from: one("from"), to: one("to"), month: one("month") }}
    />
  );
}
