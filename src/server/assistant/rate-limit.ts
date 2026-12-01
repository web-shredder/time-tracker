// A per-person request limit for the assistant, kept in memory. Each server instance counts on its
// own, so with several instances a person can make up to the limit on each (docs/runbook.md).

export const REQUESTS_PER_MINUTE = 20;
const WINDOW_MS = 60_000;

export type RateLimiter = {
  /** Records one request for key at now and returns true when it is within the limit. */
  take(key: string, now?: number): boolean;
};

export function createRateLimiter(limit = REQUESTS_PER_MINUTE, windowMs = WINDOW_MS): RateLimiter {
  const hits = new Map<string, number[]>();
  return {
    take(key, now = Date.now()) {
      const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
      if (recent.length >= limit) {
        hits.set(key, recent);
        return false;
      }
      recent.push(now);
      hits.set(key, recent);
      // Keep the map from growing without bound on a long-lived instance.
      if (hits.size > 5000) {
        for (const [k, list] of hits) if (list.every((t) => now - t >= windowMs)) hits.delete(k);
      }
      return true;
    },
  };
}

/** The limiter the route handler uses. */
export const assistantLimiter = createRateLimiter();
