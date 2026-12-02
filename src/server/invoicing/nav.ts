import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Role } from "@/lib/session";
import type { ModuleSection } from "@/ui/Shell";
import { readModules } from "./context";

/**
 * The module sections a person sees: Expenses for everyone when it is on; Invoices and Estimates
 * when on, for owners and admins, and for managers when the workspace lets them read documents.
 */
export async function moduleSections(db: SupabaseClient, workspaceId: string, role: Role): Promise<ModuleSection[]> {
  const m = await readModules(db, workspaceId);
  if (!m.invoices && !m.estimates && !m.expenses) return [];
  const out: ModuleSection[] = [];
  if (m.expenses) out.push("expenses");
  if (m.invoices || m.estimates) {
    let docs = role === "owner" || role === "admin";
    if (!docs && role === "manager") {
      const { data } = await db.rpc("can_read_documents", { ws: workspaceId });
      docs = data === true;
    }
    if (docs && m.invoices) out.push("invoices");
    if (docs && m.estimates) out.push("estimates");
  }
  return out;
}

/** True when the caller may open the Invoices and Estimates screens (role and setting; the module is checked separately). */
export async function canReadDocuments(db: SupabaseClient, workspaceId: string, role: Role): Promise<boolean> {
  if (role === "owner" || role === "admin") return true;
  if (role !== "manager") return false;
  const { data } = await db.rpc("can_read_documents", { ws: workspaceId });
  return data === true;
}
