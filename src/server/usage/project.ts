import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { monthEndOf } from "@/domain/reports/dates";
import type { Membership } from "@/lib/session";
import { listUsage } from "./actions";
import { loadUsageFormData } from "./form-data";

/** The project page's AI usage line for one month: requests, tokens, cost for an owner. Null on a read error. */
export async function loadProjectUsage(slug: string, db: SupabaseClient, m: Membership, projectId: string, month: string, today: string) {
  const to = monthEndOf(month);
  const [list, form] = await Promise.all([listUsage(slug, { from: month, to, projectIds: [projectId] }), loadUsageFormData(db, m)]);
  if (!list.ok) return null;
  const owner = m.role === "owner";
  return {
    from: month,
    to,
    requests: list.rows.reduce((s, r) => s + r.requests, 0),
    tokensIn: list.rows.reduce((s, r) => s + r.inputTokens + r.cachedInputTokens, 0),
    tokensOut: list.rows.reduce((s, r) => s + r.outputTokens, 0),
    costCents: owner ? list.rows.reduce((s, r) => s + (r.costCents ?? 0), 0) : null,
    form,
    today,
  };
}
