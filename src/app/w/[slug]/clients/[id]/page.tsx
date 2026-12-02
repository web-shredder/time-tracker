import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { atLeast } from "@/server/act";
import { readModules } from "@/server/invoicing/context";
import { canReadDocuments } from "@/server/invoicing/nav";
import { listContacts } from "@/server/invoicing/settings";
import { logoUrl } from "@/server/logos/url";
import { pageAccess } from "../../_manage/access";
import { ClientScreen } from "./ClientScreen";

export const metadata: Metadata = { title: "Client" };

// Reads the session, so the page renders per request.
export const instant = false;

/** A client's page: its contacts, its projects and, when those modules are on, its invoices and estimates. */
export default async function ClientPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { m, db } = await pageAccess(slug, "manager");
  const { data: client } = await db
    .from("clients")
    .select("id, name, website_domain, logo_path, archived_at, projects(id, name, type, archived_at)")
    .eq("workspace_id", m.workspaceId)
    .eq("id", id)
    .maybeSingle();
  if (!client) notFound();
  const modules = await readModules(db, m.workspaceId);
  const docs = (modules.invoices || modules.estimates) && (await canReadDocuments(db, m.workspaceId, m.role));
  const [contacts, invoices, estimates] = await Promise.all([
    listContacts(db, m.workspaceId, id),
    docs && modules.invoices
      ? db.from("invoices").select("id, number, issue_date, state, total_cents, due_cents, currency, due_date").eq("client_id", id).order("issue_date", { ascending: false }).limit(20)
      : Promise.resolve({ data: [] }),
    docs && modules.estimates
      ? db.from("estimates").select("id, number, issue_date, state, total_cents, currency").eq("client_id", id).order("issue_date", { ascending: false }).limit(20)
      : Promise.resolve({ data: [] }),
  ]);
  return (
    <ClientScreen
      slug={slug}
      client={{ id: client.id as string, name: client.name as string, website: (client.website_domain as string | null) ?? null, logoUrl: logoUrl(client.logo_path as string | null), archived: client.archived_at !== null }}
      projects={((client.projects ?? []) as { id: string; name: string; type: string; archived_at: string | null }[]).map((p) => ({ id: p.id, name: p.name, type: p.type, archived: p.archived_at !== null }))}
      contacts={contacts}
      canEdit={atLeast(m.role, "manager")}
      invoices={(invoices.data ?? []) as InvoiceBrief[]}
      estimates={(estimates.data ?? []) as EstimateBrief[]}
      showInvoices={Boolean(docs && modules.invoices)}
      showEstimates={Boolean(docs && modules.estimates)}
    />
  );
}

export type InvoiceBrief = { id: string; number: string; issue_date: string; state: string; total_cents: number; due_cents: number; currency: string; due_date: string };
export type EstimateBrief = { id: string; number: string; issue_date: string; state: string; total_cents: number; currency: string };
