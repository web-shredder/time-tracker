// Sums the token counts and spend of the model calls in one assistant response.

import type { LanguageModelUsage, ProviderMetadata } from "ai";
import { gatewaySpendCents, priceCents } from "./models";

export class UsageTally {
  inputTokens = 0;
  outputTokens = 0;
  cachedInputTokens = 0;
  cacheWriteTokens = 0;
  /** Spend the gateway reported, in cents, for the calls that reported one. */
  private reported = 0;
  /** Spend from the price table, in cents, for the calls that reported none. */
  private priced = 0;

  constructor(readonly model: string) {}

  add(usage: LanguageModelUsage | undefined, providerMetadata: ProviderMetadata | undefined) {
    const input = usage?.inputTokens ?? 0;
    const output = usage?.outputTokens ?? 0;
    const cached = usage?.inputTokenDetails?.cacheReadTokens ?? 0;
    const written = usage?.inputTokenDetails?.cacheWriteTokens ?? 0;
    this.inputTokens += input;
    this.outputTokens += output;
    this.cachedInputTokens += cached;
    this.cacheWriteTokens += written;
    const fromGateway = gatewaySpendCents(providerMetadata);
    if (fromGateway !== null) this.reported += fromGateway;
    else this.priced += priceCents(this.model, { inputTokens: input, outputTokens: output, cachedInputTokens: cached, cacheWriteTokens: written });
  }

  /** Adds an estimate for a call whose usage never arrived, such as a step stopped mid-stream. */
  addEstimate(cents: number) {
    this.priced += Math.max(0, cents);
  }

  get spendCents(): number {
    return this.reported + this.priced;
  }

  get empty(): boolean {
    return this.inputTokens === 0 && this.outputTokens === 0 && this.spendCents === 0;
  }
}
