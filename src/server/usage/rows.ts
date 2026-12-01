// The shape of public.usage_rows (0042) for screens and reports.

export type UsageRow = {
  id: string;
  entryDate: string;
  projectId: string;
  projectName: string;
  projectType: string;
  clientId: string;
  clientName: string;
  taskId: string;
  taskName: string;
  memberId: string | null;
  memberName: string | null;
  model: string;
  provider: string;
  agentName: string | null;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  requests: number;
  note: string;
  asanaTaskGid: string | null;
  asanaTaskName: string | null;
  source: "manual" | "api" | "assistant";
  billable: boolean;
  /** Owner only; null for everyone else. */
  costCents: number | null;
  /** Owner only: false when no price applied on the entry's date. */
  priced: boolean | null;
  /** Owner, admin and a managing manager, when the workspace has a markup; else null. */
  billableCents: number | null;
};

export type SqlRow = Record<string, unknown>;

const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export function toUsageRow(r: SqlRow): UsageRow {
  return {
    id: r.id as string,
    entryDate: r.entry_date as string,
    projectId: r.project_id as string,
    projectName: r.project_name as string,
    projectType: r.project_type as string,
    clientId: r.client_id as string,
    clientName: r.client_name as string,
    taskId: r.task_id as string,
    taskName: r.task_name as string,
    memberId: (r.member_id as string | null) ?? null,
    memberName: (r.member_name as string | null) ?? null,
    model: r.model as string,
    provider: (r.provider as string) ?? "",
    agentName: (r.agent_name as string | null) ?? null,
    inputTokens: num(r.input_tokens),
    outputTokens: num(r.output_tokens),
    cachedInputTokens: num(r.cached_input_tokens),
    requests: num(r.requests),
    note: (r.note as string) ?? "",
    asanaTaskGid: (r.asana_task_gid as string | null) ?? null,
    asanaTaskName: (r.asana_task_name as string | null) ?? null,
    source: r.source as UsageRow["source"],
    billable: r.billable === true,
    costCents: numOrNull(r.cost_cents),
    priced: r.priced === null || r.priced === undefined ? null : r.priced === true,
    billableCents: numOrNull(r.billable_cents),
  };
}

