// Models the assistant calls through the Vercel AI Gateway, and the prices used to price a response
// when the gateway does not report its own cost.
//
// Chosen from the gateway's model list on 2026-11-30 (https://ai-gateway.vercel.sh/v1/models):
// Claude Sonnet 5.5 is the newest Sonnet-class model and answers both agents; Claude Haiku 5.5 is
// the newest Haiku-class model and makes the two-way routing choice.

export const AGENT_MODEL = "anthropic/claude-sonnet-5.5";
export const ROUTER_MODEL = "anthropic/claude-haiku-5.5";

/** US dollars per million tokens, from the gateway's model list on 2026-11-30. */
export const PRICES: Record<string, { input: number; output: number; cachedInput: number; cacheWrite: number }> = {
  "anthropic/claude-sonnet-5.5": { input: 2, output: 10, cachedInput: 0.1, cacheWrite: 2.5 },
  "anthropic/claude-haiku-5.5": { input: 0.1, output: 0.5, cachedInput: 0.01, cacheWrite: 0.125 },
};

export type TokenCounts = {
  /** Every input token, cached or not. */
  inputTokens: number;
  outputTokens: number;
  /** Input tokens read from the prompt cache. */
  cachedInputTokens: number;
  /** Input tokens written to the prompt cache. */
  cacheWriteTokens?: number;
};

/** The spend of a response in cents from the price table. Unknown models are priced as Sonnet. */
export function priceCents(model: string, t: TokenCounts): number {
  const p = PRICES[model] ?? PRICES[AGENT_MODEL];
  const cacheWrite = t.cacheWriteTokens ?? 0;
  const plain = Math.max(0, t.inputTokens - t.cachedInputTokens - cacheWrite);
  const dollars =
    (plain * p.input + t.cachedInputTokens * p.cachedInput + cacheWrite * p.cacheWrite + t.outputTokens * p.output) / 1_000_000;
  return dollars * 100;
}

/**
 * The spend the gateway reports for one model call, in cents, or null. The gateway's provider
 * metadata carries it as `cost`, a string or number of US dollars.
 */
export function gatewaySpendCents(providerMetadata: unknown): number | null {
  if (!providerMetadata || typeof providerMetadata !== "object") return null;
  const gateway = (providerMetadata as Record<string, unknown>).gateway;
  if (!gateway || typeof gateway !== "object") return null;
  const raw = (gateway as Record<string, unknown>).cost;
  const dollars = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  return Number.isFinite(dollars) && dollars >= 0 ? dollars * 100 : null;
}

/** The most input one request may start with, in estimated tokens. Longer conversations are refused. */
export const MAX_INPUT_TOKENS = 60_000;
/** The most all tool results in one step may hold together, in UTF-8 bytes (about 8,000 tokens). Beyond it results are truncated (agents/shared.ts). */
export const MAX_STEP_RESULT_BYTES = 24_000;
/** The instructions and tool definitions sent with every step, in estimated tokens. */
const INSTRUCTION_TOKENS = 4_000;

const encoder = new TextEncoder();

/** A conservative token estimate: one token for every three UTF-8 bytes, so non-ASCII text is not undercounted. */
export function estimateTokens(text: string): number {
  return Math.ceil(encoder.encode(text).length / 3);
}

/** The most one step can spend, in cents: its input at the cache-write price and the output cap. */
export function stepWorstCents(inputTokens: number, maxOutputTokens: number): number {
  const p = PRICES[AGENT_MODEL];
  return ((inputTokens * p.cacheWrite + maxOutputTokens * p.output) / 1_000_000) * 100;
}

/** The estimated input of a request's first step: the messages sent plus the instructions and tools. */
export function estimateInputTokens(messages: unknown[]): number {
  return estimateTokens(JSON.stringify(messages)) + INSTRUCTION_TOKENS;
}

/**
 * The most one request can spend, in cents, reserved against the monthly limit before any model
 * call and settled to the real spend afterwards. Each step resends everything before it, so step
 * k reads the first input plus k times what one step can add (its output at the cap and one tool
 * result at its ceiling). Every input token is priced at the cache-write price, the highest input
 * price, and every step writes the output cap. One routing call is added.
 */
export function requestReserveCents(firstInputTokens: number, steps: number, maxOutputTokens: number): number {
  const p = PRICES[AGENT_MODEL];
  const growth = maxOutputTokens + Math.ceil(MAX_STEP_RESULT_BYTES / 3);
  const inputTokens = steps * firstInputTokens + growth * ((steps * (steps - 1)) / 2);
  const agentDollars = (inputTokens * p.cacheWrite + steps * maxOutputTokens * p.output) / 1_000_000;
  const router = priceCents(ROUTER_MODEL, { inputTokens: 3_000, outputTokens: 20, cachedInputTokens: 0, cacheWriteTokens: 3_000 });
  return Math.ceil(agentDollars * 100 + router);
}
