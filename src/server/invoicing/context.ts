import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { notFound } from "next/navigation";
import { cache } from "react";
import { MODULES, modulesFrom, type ModuleKey, type Modules } from "@/domain/modules";
import { requireMember, type Role } from "@/lib/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { atLeast, NO_PERMISSION } from "@/server/act";

// The context of every invoicing, estimate and expense function: the caller's database client
// (row-level security decides), workspace, member and role. The functions in ./invoices.ts,
// ./estimates.ts, ./expenses.ts and ./settings.ts take it, so the server actions and the
// Harvest-compatible API can call the same code with their own session.

export type BillingCtx = {
  db: SupabaseClient;
  workspaceId: string;
  memberId: string;
  role: Role;
};

export type Fail = { ok: false; error: string };
export type Ok<T extends object = object> = { ok: true } & T;
export type Res<T extends object = object> = Ok<T> | Fail;

export function moduleOffMessage(module: ModuleKey): string {
  const label = MODULES.find((m) => m.key === module)?.label ?? module;
  return `${label} are off in this workspace. An owner or admin can turn them on in Settings.`;
}

/** The workspace's modules, read with the caller's client. */
export async function readModules(db: SupabaseClient, workspaceId: string): Promise<Modules> {
  const { data, error } = await db
    .from("workspaces")
    .select("invoices_enabled, estimates_enabled, expenses_enabled")
    .eq("id", workspaceId)
    .maybeSingle();
  // Before migration 0053 the columns do not exist: every module is off.
  if (error) return modulesFrom(null);
  return modulesFrom(data);
}

/** The modules of a workspace for the signed-in person, once per request. */
export const modulesForSlug = cache(async (slug: string): Promise<Modules> => {
  const m = await requireMember(slug);
  return readModules(await createServerSupabase(), m.workspaceId);
});

/**
 * The caller's context for a module's server function: refuses when the module is off or the
 * role is below min. The database refuses the writes too; this gives a plain message first.
 */
export async function billingContext(slug: string, module: ModuleKey | ModuleKey[], min: Role = "member"): Promise<{ ok: true; ctx: BillingCtx } | Fail> {
  if (typeof slug !== "string" || slug === "") return { ok: false, error: "Choose a workspace." };
  const m = await requireMember(slug);
  if (!atLeast(m.role, min)) return { ok: false, error: NO_PERMISSION };
  const db = await createServerSupabase();
  const mods = await readModules(db, m.workspaceId);
  for (const key of Array.isArray(module) ? module : [module]) {
    if (!mods[key]) return { ok: false, error: moduleOffMessage(key) };
  }
  return { ok: true, ctx: { db, workspaceId: m.workspaceId, memberId: m.memberId, role: m.role } };
}

/** For pages: the context, or the app's not-found page when the module is off or the role is below min. */
export async function modulePage(slug: string, module: ModuleKey | ModuleKey[], min: Role = "member"): Promise<BillingCtx & { modules: Modules }> {
  const m = await requireMember(slug);
  if (!atLeast(m.role, min)) notFound();
  const db = await createServerSupabase();
  const modules = await readModules(db, m.workspaceId);
  for (const key of Array.isArray(module) ? module : [module]) if (!modules[key]) notFound();
  return { db, workspaceId: m.workspaceId, memberId: m.memberId, role: m.role, modules };
}

/** Owners and admins manage invoices and estimates. */
export function isBillingAdmin(role: Role): boolean {
  return role === "owner" || role === "admin";
}

/** A plain message for a database error from these functions. */
export function billingDbMessage(error: { code?: string; message: string; details?: string | null; hint?: string | null }): string {
  const text = `${error.message} ${error.details ?? ""}`;
  if (error.hint === "module_off" || /off in this workspace/.test(error.message)) return error.message;
  if (error.code === "42501" || /row-level security|permission denied/i.test(text)) {
    if (/^Only /.test(error.message)) return error.message;
    return NO_PERMISSION;
  }
  if (error.code === "23505") return /number/i.test(text) ? "That number is already used. Choose another." : "That already exists.";
  if (/month_locked/.test(error.message)) return "This month is closed.";
  if (/project_archived/.test(error.message)) return "This project is archived. Choose another project.";
  if (error.code === "23503") return "That record no longer exists. Reload the page.";
  if (error.code === "P0001" || error.code === "22023" || error.code === "23514") {
    if (error.code === "23514") return "One of the values is out of range. Check the amounts and dates.";
    return error.message;
  }
  console.error("Invoicing database error", error.code, error.message);
  return "Could not save the change. Try again.";
}
