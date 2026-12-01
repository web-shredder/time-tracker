import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { usageMonths, type UsageMonth } from "@/domain/reports/usage";
import { toUsageRow } from "../usage/rows";

/**
 * AI usage per project and month from public.usage_rows (security invoker: row-level security
 * decides the rows, and cost is null for everyone but an owner).
 */
export async function loadUsageMonths(db: SupabaseClient, workspaceId: string, from: string, to: string): Promise<UsageMonth[]> {
  const { data, error } = await db.rpc("usage_rows", { p_ws: workspaceId, p_from: from, p_to: to });
  if (error) throw new Error(`usage_rows: ${error.message}`);
  return usageMonths(((data ?? []) as Record<string, unknown>[]).map(toUsageRow));
}
