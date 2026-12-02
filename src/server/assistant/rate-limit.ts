// A per-person request limit for the assistant, kept in memory. Each server instance counts on its
// own, so with several instances a person can make up to the limit on each (docs/runbook.md).

export const REQUESTS_PER_MINUTE = 20;
const WINDOW_MS = 60_000;

export type RateLimiter = {
  /** Records one request for key at now and returns true when it is within the limit. */
  take(key: string, now?: number): boolean;
  /** Whole seconds until key may send again (0 when it may now). */
  retryAfter(key: string, now?: number): number;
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
    retryAfter(key, now = Date.now()) {
      const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
      if (recent.length < limit) return 0;
      // The oldest request in the window leaves it first.
      return Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000));
    },
  };
}

/** The limiter the route handler uses. */
export const assistantLimiter = createRateLimiter();
