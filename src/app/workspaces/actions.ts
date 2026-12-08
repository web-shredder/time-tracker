"use server";

import { refresh } from "next/cache";
import { getSession } from "@/lib/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { fail, type Result } from "@/server/act";

/**
 * Saves the signed-in person's order for their workspaces; the first is their default
 * (migration 0063). The database checks that each one is a workspace they belong to.
 */
export async function saveWorkspaceOrder(slugs: string[]): Promise<Result> {
  const session = await getSession();
  if (!session || session.demo) return fail("Sign in to change the order of your workspaces.");
  if (!Array.isArray(slugs) || slugs.some((s) => typeof s !== "string")) return fail("Could not save the order. Reload the page.");
  const db = await createServerSupabase();
  const { error } = await db.rpc("set_workspace_order", { slugs });
  if (error) {
    if (["42501", "22023"].includes(error.code ?? "")) return fail(error.message);
    console.error("Workspace order failed", error.code, error.message);
    return fail("Could not save the order. Try again.");
  }
  refresh();
  return { ok: true };
}
