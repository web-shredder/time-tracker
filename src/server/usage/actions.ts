"use server";

// Server actions for AI usage entries, the AI model price list, the usage settings and workspace
// API tokens. Everything is written with the person's own session, so row-level security decides:
// usage entries follow the time entry rules, prices and tokens are owner and admin, the assistant's
// usage target is owner only (a trigger). Cost reaches an owner only (usage_rows, 0042).

import { PRICES } from "../assistant/models";
import { pricesFromAssistantTable } from "@/domain/usage/prices";
import { todayIn } from "@/domain/week";
import { atLeast, cleanName, context, dbMessage, isDate, isId, type Result } from "../act";
import { checkAsanaTask } from "../asana/attach";
import { API_SCOPES, newApiToken, scopeAllowed } from "./tokens";
import { toUsageRow, type SqlRow, type UsageRow } from "./rows";

export type { UsageRow } from "./rows";

export type UsageQuery = { from: string; to: string; projectIds?: string[]; clientIds?: string[]; model?: string | null };

/** The usage entries the caller can read in a range, newest first. */
export async function listUsage(slug: string, q: UsageQuery): Promise<Result<{ rows: UsageRow[]; role: string }>> {
  const c = await context(slug, "member");
  if (!c.ok) return c;
  if (!isDate(q?.from) || !isDate(q?.to) || q.to < q.from) return { ok: false, error: "Choose a date range." };
  const projectIds = (q.projectIds ?? []).filter(isId);
  const clientIds = (q.clientIds ?? []).filter(isId);
  const { data, error } = await c.ctx.db.rpc("usage_rows", {
    p_ws: c.ctx.m.workspaceId,
    p_from: q.from,
    p_to: q.to,
    p_project_ids: projectIds.length ? projectIds : null,
    p_client_ids: clientIds.length ? clientIds : null,
  });
  if (error) return { ok: false, error: dbMessage(error) };
  let rows = ((data ?? []) as SqlRow[]).map(toUsageRow);
  if (q.model) rows = rows.filter((r) => r.model.toLowerCase() === q.model!.toLowerCase());
  rows.sort((a, b) => (a.entryDate === b.entryDate ? 0 : a.entryDate < b.entryDate ? 1 : -1));
  return { ok: true, rows, role: c.ctx.m.role };
}

export type AddUsageInput = {
  id?: string;
  projectId: string;
  taskId: string;
  entryDate: string;
  model: string;
  provider?: string;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  requests?: number;
  /** The person who ran it; a member can only name themselves. Null: nobody. */
  memberId?: string | null;
  agentName?: string | null;
  note?: string;
  asanaTaskGid?: string | null;
};

const MAX = 100_000_000_000;
const whole = (v: unknown, min = 0) => typeof v === "number" && Number.isInteger(v) && v >= min && v <= MAX;

/** Adds or changes a usage entry by hand (source manual). */
export async function saveUsage(slug: string, input: AddUsageInput): Promise<Result<{ id: string }>> {
  const c = await context(slug, "member");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  if (!input || !isId(input.projectId)) return { ok: false, error: "Choose a project." };
  if (!isId(input.taskId)) return { ok: false, error: "Choose a task." };
  if (!isDate(input.entryDate)) return { ok: false, error: "Enter a real date." };
  const model = cleanName(input.model, "model", 200);
  if (!model.ok) return model;
  if (!whole(input.inputTokens) || !whole(input.outputTokens) || !whole(input.cachedInputTokens ?? 0)) return { ok: false, error: "Enter token counts as whole numbers." };
  if ((input.inputTokens ?? 0) + (input.outputTokens ?? 0) + (input.cachedInputTokens ?? 0) === 0) return { ok: false, error: "Enter at least one token." };
  if (!whole(input.requests ?? 1, 1)) return { ok: false, error: "Enter requests as a whole number from 1." };
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (note.length > 2000) return { ok: false, error: "Keep the note under 2,000 characters." };
  let memberId = input.memberId ?? null;
  if (memberId !== null && !isId(memberId)) return { ok: false, error: "Choose a person." };
  if (!atLeast(m.role, "manager") && memberId !== m.memberId) memberId = m.memberId;
  const asana = await checkAsanaTask(db, m.workspaceId, input.projectId, input.asanaTaskGid);
  if (!asana.ok) return asana;
  const row = {
    workspace_id: m.workspaceId,
    project_id: input.projectId,
    task_id: input.taskId,
    entry_date: input.entryDate,
    model: model.value,
    provider: (input.provider ?? "").trim().slice(0, 100),
    input_tokens: input.inputTokens,
    output_tokens: input.outputTokens,
    cached_input_tokens: input.cachedInputTokens ?? 0,
    requests: input.requests ?? 1,
    member_id: memberId,
    agent_name: input.agentName?.trim().slice(0, 200) || null,
    note,
    asana_task_gid: asana.task?.gid ?? null,
    asana_task_name: asana.task?.name ?? null,
  };
  if (input.id) {
    if (!isId(input.id)) return { ok: false, error: "That usage entry was not found." };
    const { data, error } = await db.from("usage_entries").update(row).eq("id", input.id).eq("workspace_id", m.workspaceId).select("id");
    if (error) return { ok: false, error: usageError(error) };
    if (!data?.length) return { ok: false, error: "That usage entry was not found, or you cannot change it." };
    return { ok: true, id: data[0].id as string };
  }
  const { data, error } = await db.from("usage_entries").insert({ ...row, source: "manual", created_by: m.memberId }).select("id");
  if (error) return { ok: false, error: usageError(error) };
  return { ok: true, id: (data?.[0]?.id as string) ?? "" };
}

function usageError(error: { message: string; code?: string; details?: string | null; hint?: string | null }): string {
  if (/task_not_on_project/.test(error.message)) return "Choose a task that belongs to this project.";
  if (/row-level security/i.test(error.message)) return "You cannot add AI usage to this project.";
  return dbMessage(error as never);
}

export async function deleteUsage(slug: string, id: string): Promise<Result> {
  const c = await context(slug, "member");
  if (!c.ok) return c;
  if (!isId(id)) return { ok: false, error: "That usage entry was not found." };
  const { data, error } = await c.ctx.db.from("usage_entries").delete().eq("id", id).eq("workspace_id", c.ctx.m.workspaceId).select("id");
  if (error) return { ok: false, error: usageError(error) };
  return data?.length ? { ok: true } : { ok: false, error: "That usage entry was not found, or you cannot delete it." };
}

// ---------------------------------------------------------------------------------------------
// Model prices

export type PriceRow = {
  id: string;
  model: string;
  provider: string;
  inputPerMillionCents: number;
  outputPerMillionCents: number;
  cachedInputPerMillionCents: number;
  effectiveFrom: string;
};

export type UsageSettings = {
  markupPercent: number | null;
  assistantProjectId: string | null;
  assistantTaskId: string | null;
};

export async function loadModelPrices(slug: string): Promise<Result<{ prices: PriceRow[]; settings: UsageSettings; canSetAssistant: boolean; unpricedModels: string[] }>> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  const [{ data, error }, ws, used] = await Promise.all([
    db.from("model_prices").select("*").eq("workspace_id", m.workspaceId).order("model").order("effective_from", { ascending: false }),
    db.from("workspaces").select("usage_markup_percent, assistant_usage_project_id, assistant_usage_task_id").eq("id", m.workspaceId).single(),
    db.from("usage_entries").select("model").eq("workspace_id", m.workspaceId).limit(5000),
  ]);
  if (error) return { ok: false, error: dbMessage(error) };
  const prices = (data ?? []).map((r) => ({
    id: r.id as string,
    model: r.model as string,
    provider: (r.provider as string) ?? "",
    inputPerMillionCents: Number(r.input_per_million_cents),
    outputPerMillionCents: Number(r.output_per_million_cents),
    cachedInputPerMillionCents: Number(r.cached_input_per_million_cents),
    effectiveFrom: r.effective_from as string,
  }));
  const priced = new Set(prices.map((p) => p.model.toLowerCase()));
  const unpriced = [...new Set((used.data ?? []).map((r) => r.model as string))].filter((x) => !priced.has(x.toLowerCase())).sort();
  return {
    ok: true,
    prices,
    canSetAssistant: m.role === "owner",
    unpricedModels: unpriced,
    settings: {
      markupPercent: ws.data?.usage_markup_percent === null || ws.data?.usage_markup_percent === undefined ? null : Number(ws.data.usage_markup_percent),
      assistantProjectId: (ws.data?.assistant_usage_project_id as string | null) ?? null,
      assistantTaskId: (ws.data?.assistant_usage_task_id as string | null) ?? null,
    },
  };
}

export type PriceInput = { model: string; provider?: string; inputPerMillionCents: number; outputPerMillionCents: number; cachedInputPerMillionCents?: number; effectiveFrom: string };

const price = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 10_000_000;

/** Adds a price from a date. A later price for the same model replaces it from its own date. */
export async function addModelPrice(slug: string, input: PriceInput): Promise<Result> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  const model = cleanName(input?.model, "model", 200);
  if (!model.ok) return model;
  if (!price(input.inputPerMillionCents) || !price(input.outputPerMillionCents) || !price(input.cachedInputPerMillionCents ?? 0)) {
    return { ok: false, error: "Enter prices of 0 or more per million tokens." };
  }
  if (!isDate(input.effectiveFrom)) return { ok: false, error: "Enter the date the price starts." };
  const { error } = await c.ctx.db.from("model_prices").insert({
    workspace_id: c.ctx.m.workspaceId,
    model: model.value,
    provider: (input.provider ?? "").trim().slice(0, 100),
    input_per_million_cents: input.inputPerMillionCents,
    output_per_million_cents: input.outputPerMillionCents,
    cached_input_per_million_cents: input.cachedInputPerMillionCents ?? 0,
    effective_from: input.effectiveFrom,
  });
  return error ? { ok: false, error: dbMessage(error, `${model.value} already has a price from ${input.effectiveFrom}.`) } : { ok: true };
}

export async function deleteModelPrice(slug: string, id: string): Promise<Result> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  if (!isId(id)) return { ok: false, error: "That price was not found." };
  const { error } = await c.ctx.db.from("model_prices").delete().eq("id", id).eq("workspace_id", c.ctx.m.workspaceId);
  return error ? { ok: false, error: dbMessage(error) } : { ok: true };
}

/** Adds the assistant's own models at its prices, from January 1, 2000, for models not yet listed. */
export async function addAssistantModelPrices(slug: string): Promise<Result<{ added: number }>> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  const { data } = await c.ctx.db.from("model_prices").select("model").eq("workspace_id", c.ctx.m.workspaceId);
  const have = new Set((data ?? []).map((r) => (r.model as string).toLowerCase()));
  const rows = pricesFromAssistantTable(PRICES)
    .filter((p) => !have.has(p.model.toLowerCase()))
    .map((p) => ({
      workspace_id: c.ctx.m.workspaceId,
      model: p.model,
      provider: p.provider,
      input_per_million_cents: p.inputPerMillionCents,
      output_per_million_cents: p.outputPerMillionCents,
      cached_input_per_million_cents: p.cachedInputPerMillionCents,
      effective_from: "2000-01-01",
    }));
  if (rows.length === 0) return { ok: true, added: 0 };
  const { error } = await c.ctx.db.from("model_prices").insert(rows);
  return error ? { ok: false, error: dbMessage(error) } : { ok: true, added: rows.length };
}

/** The markup on AI cost for the billable amount: a percent, or null for no billable amount. */
export async function setUsageMarkup(slug: string, percent: number | null): Promise<Result> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  if (percent !== null && !(typeof percent === "number" && Number.isFinite(percent) && percent >= 0 && percent <= 1000)) {
    return { ok: false, error: "Enter a markup from 0 to 1,000 percent, or leave it empty." };
  }
  const { error } = await c.ctx.db.from("workspaces").update({ usage_markup_percent: percent }).eq("id", c.ctx.m.workspaceId);
  return error ? { ok: false, error: dbMessage(error) } : { ok: true };
}

/** Where the assistant's own usage is recorded: an internal project and task, or null (off). Owner only. */
export async function setAssistantUsageTarget(slug: string, target: { projectId: string; taskId: string } | null): Promise<Result> {
  const c = await context(slug, "owner");
  if (!c.ok) return c;
  if (target && (!isId(target.projectId) || !isId(target.taskId))) return { ok: false, error: "Choose an internal project and a task." };
  const { error } = await c.ctx.db
    .from("workspaces")
    .update({ assistant_usage_project_id: target?.projectId ?? null, assistant_usage_task_id: target?.taskId ?? null })
    .eq("id", c.ctx.m.workspaceId);
  if (error) return { ok: false, error: /internal project/.test(error.message) ? "Choose an internal project of this workspace and one of its tasks." : dbMessage(error) };
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// API tokens

export type ApiTokenRow = {
  id: string;
  name: string;
  hint: string;
  scopes: string[];
  createdByName: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

/** Owners and admins list every token of the workspace; anyone else lists their own (row-level security). */
export async function listApiTokens(slug: string): Promise<Result<{ tokens: ApiTokenRow[] }>> {
  const c = await context(slug, "member");
  if (!c.ok) return c;
  const { data, error } = await c.ctx.db
    .from("api_tokens")
    .select("id, name, token_hint, scopes, created_at, last_used_at, revoked_at, creator:members(name, email)")
    .eq("workspace_id", c.ctx.m.workspaceId)
    .order("created_at", { ascending: false });
  if (error) return { ok: false, error: dbMessage(error) };
  return {
    ok: true,
    tokens: (data ?? []).map((r) => {
      const creator = r.creator as unknown as { name: string | null; email: string } | null;
      return {
        id: r.id as string,
        name: r.name as string,
        hint: (r.token_hint as string) ?? "",
        scopes: (r.scopes as string[]) ?? [],
        createdByName: creator ? creator.name || creator.email : null,
        createdAt: r.created_at as string,
        lastUsedAt: (r.last_used_at as string | null) ?? null,
        revokedAt: (r.revoked_at as string | null) ?? null,
      };
    }),
  };
}

/**
 * Creates a token with the given scopes (reports:read by default). The token is returned once and
 * never stored. Any person may create one for themselves; the database refuses a scope their role
 * may not hold (app.api_scopes_allowed, migration 0052).
 */
export async function createApiToken(slug: string, name: string, scopes: string[] = ["reports:read"]): Promise<Result<{ token: string; id: string }>> {
  const c = await context(slug, "member");
  if (!c.ok) return c;
  const clean = cleanName(name, "token name", 100);
  if (!clean.ok) return clean;
  const chosen = [...new Set(Array.isArray(scopes) ? scopes : [])];
  if (chosen.length === 0) return { ok: false, error: "Choose at least one scope." };
  if (!chosen.every((s) => (API_SCOPES as readonly string[]).includes(s))) return { ok: false, error: "That scope is not valid. Reload the page." };
  if ((chosen.includes("rates:read") || chosen.includes("people:read")) && !chosen.includes("reports:read")) {
    return { ok: false, error: "Rates and emails are added to reads: choose Read reports too." };
  }
  const refused = chosen.find((s) => !scopeAllowed(c.ctx.m.role, s));
  if (refused) return { ok: false, error: `Your role cannot hold the ${refused} scope.` };
  const t = newApiToken();
  const { data, error } = await c.ctx.db
    .from("api_tokens")
    .insert({ workspace_id: c.ctx.m.workspaceId, name: clean.value, token_hash: t.hash, token_hint: t.hint, scopes: chosen, created_by: c.ctx.m.memberId })
    .select("id");
  if (error) return { ok: false, error: dbMessage(error) };
  return { ok: true, token: t.token, id: (data?.[0]?.id as string) ?? "" };
}

/** Revokes the caller's own token, or any token of the workspace for an owner or admin. */
export async function revokeApiToken(slug: string, id: string): Promise<Result> {
  const c = await context(slug, "member");
  if (!c.ok) return c;
  if (!isId(id)) return { ok: false, error: "That token was not found." };
  const { data, error } = await c.ctx.db.rpc("revoke_api_token", { p_token: id });
  if (error) return { ok: false, error: dbMessage(error) };
  return data === true ? { ok: true } : { ok: false, error: "That token was not found or is already revoked." };
}

/** Today's date in the workspace, for the add usage form's default. */
export async function usageToday(slug: string): Promise<Result<{ today: string }>> {
  const c = await context(slug, "member");
  if (!c.ok) return c;
  const { data } = await c.ctx.db.from("workspaces").select("timezone").eq("id", c.ctx.m.workspaceId).single();
  return { ok: true, today: todayIn((data?.timezone as string) ?? "UTC") };
}

export type ApiSettings = {
  /** The workspace's account id, sent as Harvest-Account-Id. */
  accountId: number;
  /** "Accept API tokens in the URL (for older Harvest integrations)". */
  queryTokens: boolean;
  /** Owners and admins change the setting and see every token. */
  canManage: boolean;
  role: string;
};

export async function loadApiSettings(slug: string): Promise<Result<{ settings: ApiSettings }>> {
  const c = await context(slug, "member");
  if (!c.ok) return c;
  const { data, error } = await c.ctx.db.from("workspaces").select("account_id, api_query_tokens").eq("id", c.ctx.m.workspaceId).single();
  if (error || !data) return { ok: false, error: "The workspace could not be read. Try again." };
  return {
    ok: true,
    settings: {
      accountId: Number(data.account_id),
      queryTokens: data.api_query_tokens === true,
      canManage: c.ctx.m.role === "owner" || c.ctx.m.role === "admin",
      role: c.ctx.m.role,
    },
  };
}

/** Turns "Accept API tokens in the URL" on or off. Owner and admin (the workspaces update policy). */
export async function setApiQueryTokens(slug: string, on: boolean): Promise<Result> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  if (typeof on !== "boolean") return { ok: false, error: "Choose on or off." };
  const { data, error } = await c.ctx.db.from("workspaces").update({ api_query_tokens: on }).eq("id", c.ctx.m.workspaceId).select("id");
  if (error) return { ok: false, error: dbMessage(error) };
  return data?.length ? { ok: true } : { ok: false, error: "You do not have permission to change this." };
}
