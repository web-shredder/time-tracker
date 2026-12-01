import "server-only";
import { createServiceSupabase } from "@/lib/supabase/service";

// Installation administrators: the addresses in INSTALL_ADMIN_EMAILS (comma separated). The
// server copies the list into app.install_admins with the secret key; the database functions of
// the Installation page check the caller's confirmed address against that table (migration 0040).
// This module only decides whether to show the account menu link.

/** The addresses in INSTALL_ADMIN_EMAILS, lowercase. */
export function installAdminEmails(env: Record<string, string | undefined> = process.env): string[] {
  return (env.INSTALL_ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
}

/** Makes app.install_admins match INSTALL_ADMIN_EMAILS. Runs when the Installation page is opened. */
export async function syncInstallAdmins(): Promise<void> {
  const { error } = await createServiceSupabase().rpc("sync_install_admins", { emails: installAdminEmails() });
  if (error) throw new Error(`Could not sync installation administrators: ${error.message}`);
}
