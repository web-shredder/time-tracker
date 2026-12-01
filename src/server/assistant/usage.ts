import "server-only";
import { createServiceSupabase } from "@/lib/supabase/service";
import type { UsageTally } from "./tally";

// The assistant's spend: a reservation against the monthly limit before a request, settled to the
// real spend after it, and a row for each routing call.

export { LIMIT_MESSAGE } from "@/domain/assistant/messages";

/**
 * Reserves `cents` of this month's limit for one request (requestReserveCents), atomically with
 * the limit check (public.assistant_reserve). Returns the pending row's id, or null when the
 * workspace is at its limit.
 */
export async function reserveSpend(workspaceId: string, memberId: string, cents: number): Promise<string | null> {
  const { data, error } = await createServiceSupabase().rpc("assistant_reserve", {
    p_ws: workspaceId,
    p_member: memberId,
    p_cents: cents,
  });
  if (error) throw new Error(`assistant_reserve: ${error.message}`);
  return typeof data === "string" ? data : null;
}

/**
 * Replaces a reservation with what the agent's answer used: on completion, on error and on a
 * stop, with the tally so far (zero when nothing ran). A failed settle is tried once more; after
 * that the row stays pending and counts at its reserved amount until the sweep in
 * public.assistant_reserve settles it at that amount.
 */
export async function settleSpend(reservationId: string, agent: "log" | "ask" | "manage", tally: UsageTally | null): Promise<void> {
  const args = {
    p_id: reservationId,
    p_agent: agent,
    p_model: tally?.model ?? "",
    p_input_tokens: tally?.inputTokens ?? 0,
    p_output_tokens: tally?.outputTokens ?? 0,
    p_cached_input_tokens: tally?.cachedInputTokens ?? 0,
    p_spend_cents: tally ? Math.round(tally.spendCents * 10_000) / 10_000 : 0,
  };
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const { error } = await createServiceSupabase().rpc("assistant_settle", args);
      if (!error) return;
      console.error(`Could not settle assistant spend (attempt ${attempt})`, error.message);
    } catch (error) {
      console.error(`Could not settle assistant spend (attempt ${attempt})`, error instanceof Error ? error.message : error);
    }
  }
}

export type UsageRow = {
  workspaceId: string;
  memberId: string;
  agent: "router" | "log" | "ask" | "manage";
  tally: UsageTally;
};

/**
 * Writes one settled usage row (a routing call) with the service client. Row-level security lets
 * nobody write this table through the API, so the server records usage itself.
 */
export async function recordUsage(row: UsageRow): Promise<void> {
  if (row.tally.empty) return;
  const { error } = await createServiceSupabase()
    .from("assistant_usage")
    .insert({
      workspace_id: row.workspaceId,
      member_id: row.memberId,
      agent: row.agent,
      model: row.tally.model,
      input_tokens: row.tally.inputTokens,
      output_tokens: row.tally.outputTokens,
      cached_input_tokens: row.tally.cachedInputTokens,
      spend_cents: Math.round(row.tally.spendCents * 10_000) / 10_000,
    });
  if (error) console.error("Could not record assistant usage", error.message);
}
