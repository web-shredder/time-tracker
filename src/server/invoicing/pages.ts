import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logoUrl } from "@/server/logos/url";
import { listContacts, type ClientContact } from "./settings";

// Lists the invoice, estimate and expense screens read with the caller's client.

export type DocClient = { id: string; name: string; logoUrl: string | null; archived: boolean };
export type DocProject = { id: string; name: string; type: string; clientId: string; archived: boolean };
export type DocMember = { id: string; name: string };

export async function loadDocClients(db: SupabaseClient, ws: string): Promise<DocClient[]> {
  const { data } = await db.from("clients").select("id, name, logo_path, archived_at").eq("workspace_id", ws).order("name");
  return (data ?? []).map((c) => ({ id: c.id as string, name: c.name as string, logoUrl: logoUrl(c.logo_path as string | null), archived: c.archived_at !== null }));
}

export async function loadDocProjects(db: SupabaseClient, ws: string): Promise<DocProject[]> {
  const { data } = await db.from("projects").select("id, name, type, client_id, archived_at").eq("workspace_id", ws).order("name");
  return (data ?? []).map((p) => ({ id: p.id as string, name: p.name as string, type: p.type as string, clientId: p.client_id as string, archived: p.archived_at !== null }));
}

export async function loadDocMembers(db: SupabaseClient, ws: string): Promise<DocMember[]> {
  const { data } = await db.from("members").select("id, name, email").eq("workspace_id", ws);
  return (data ?? []).map((m) => ({ id: m.id as string, name: (m.name as string) || (m.email as string) }));
}

export async function loadClientContacts(db: SupabaseClient, ws: string, clientId?: string): Promise<ClientContact[]> {
  return listContacts(db, ws, clientId);
}

/** The workspace's name, logo and document header for the sheet. */
export async function loadDocHeader(db: SupabaseClient, ws: string): Promise<{ name: string; logoUrl: string | null }> {
  const { data } = await db.from("workspaces").select("name, logo_path").eq("id", ws).maybeSingle();
  return { name: (data?.name as string) ?? "", logoUrl: logoUrl((data?.logo_path as string | null) ?? null) };
}
