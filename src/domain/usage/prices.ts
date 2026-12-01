// AI usage money. A usage entry's cost is computed in the database from the workspace's price list
// (migration 0042, app.refresh_usage_money); usageCostCents is the same formula for previews and
// tests. Prices are cents per million tokens.

export type ModelPrice = {
  model: string;
  provider: string;
  inputPerMillionCents: number;
  outputPerMillionCents: number;
  cachedInputPerMillionCents: number;
};

/**
 * input_tokens are the input tokens at the full input price (not read from a cache);
 * cached_input_tokens are input tokens read from a prompt cache.
 */
export function usageCostCents(
  tokens: { inputTokens: number; outputTokens: number; cachedInputTokens: number },
  price: Pick<ModelPrice, "inputPerMillionCents" | "outputPerMillionCents" | "cachedInputPerMillionCents"> | null,
): number {
  if (!price) return 0;
  const raw =
    (tokens.inputTokens * price.inputPerMillionCents +
      tokens.outputTokens * price.outputPerMillionCents +
      tokens.cachedInputTokens * price.cachedInputPerMillionCents) /
    1_000_000;
  return Math.round(raw * 10_000) / 10_000;
}

/**
 * The price list a workspace starts from: the assistant's own price table (US dollars per million
 * tokens) as cents per million, with the provider from the model id ("anthropic/claude-...").
 */
export function pricesFromAssistantTable(table: Record<string, { input: number; output: number; cachedInput: number }>): ModelPrice[] {
  return Object.entries(table).map(([id, p]) => {
    const [provider, model] = id.includes("/") ? [id.split("/")[0], id.split("/").slice(1).join("/")] : ["", id];
    return {
      model,
      provider,
      inputPerMillionCents: Math.round(p.input * 100 * 10_000) / 10_000,
      outputPerMillionCents: Math.round(p.output * 100 * 10_000) / 10_000,
      cachedInputPerMillionCents: Math.round(p.cachedInput * 100 * 10_000) / 10_000,
    };
  });
}

/** Tokens written short for tables: 950, 12.4K, 3.1M, 1.2B. */
export function formatTokens(n: number): string {
  const abs = Math.abs(n);
  if (abs < 1000) return String(Math.round(n));
  if (abs < 1_000_000) return `${trim(n / 1000)}K`;
  if (abs < 1_000_000_000) return `${trim(n / 1_000_000)}M`;
  return `${trim(n / 1_000_000_000)}B`;
}

function trim(x: number): string {
  return (Math.abs(x) >= 100 ? Math.round(x).toString() : x.toFixed(1)).replace(/\.0$/, "");
}
