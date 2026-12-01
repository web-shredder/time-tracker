import "server-only";
import { todayIn } from "@/domain/week";
import { createServiceSupabase } from "@/lib/supabase/service";
import type { UsageTally } from "../assistant/tally";

// The assistant's own usage as AI usage entries. Off by default: an owner chooses one internal
// project and task in Settings, AI models ("Record the assistant's usage on"), and each settled
// model call of a request (the routing call and the agent's answer) is then also written there
// with source 'assistant' and the person who asked. It is never attributed to the project the
// person was looking at. A failure is logged and never fails the answer.

export async function recordAssistantUsageEntry(workspaceId: string, memberId: string, agent: string, tally: UsageTally): Promise<void> {
  if (tally.empty) return;
  try {
    const db = createServiceSupabase();
    const { data: ws } = await db
      .from("workspaces")
      .select("timezone, assistant_usage_project_id, assistant_usage_task_id")
      .eq("id", workspaceId)
      .single();
    if (!ws?.assistant_usage_project_id || !ws.assistant_usage_task_id) return;
    const [provider, model] = tally.model.includes("/") ? [tally.model.split("/")[0], tally.model.split("/").slice(1).join("/")] : ["", tally.model];
    const cached = Math.max(0, tally.cachedInputTokens);
    const row = {
      project_id: ws.assistant_usage_project_id,
      task_id: ws.assistant_usage_task_id,
      entry_date: todayIn(ws.timezone as string),
      model,
      provider,
      // Input tokens at the full price: every input token minus the ones read from the cache.
      input_tokens: Math.max(0, tally.inputTokens - cached),
      output_tokens: Math.max(0, tally.outputTokens),
      cached_input_tokens: cached,
      requests: 1,
      member_id: memberId,
      agent_name: `Assistant: ${agent === "router" ? "routing" : agent}`,
      note: "",
    };
    const { data, error } = await db.rpc("usage_api_insert", { p_ws: workspaceId, p_source: "assistant", p_created_by: null, p_rows: [row] });
    const failed = error ? error.message : (data as { status: string; error: string | null }[] | null)?.find((r) => r.status === "error")?.error;
    if (failed) console.error("Could not record the assistant's usage entry", failed);
  } catch (error) {
    console.error("Could not record the assistant's usage entry", error instanceof Error ? error.message : "unknown");
  }
}
