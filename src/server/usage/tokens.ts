import { createHash, randomBytes } from "node:crypto";

// Workspace API tokens. A token is "tt_" plus 32 random bytes (base64url). Only its SHA-256 hash is
// stored (api_tokens.token_hash, never readable through the API role); the token itself is shown
// once, when it is created. A token of 256 random bits needs no slow hash.

export const TOKEN_PREFIX = "tt_";

/**
 * The scopes a token can have (docs/setup/API.md): usage:write posts AI usage; reports:read reads
 * time, retainers, clients, projects and people; rates:read adds billable rates, amounts and fees
 * to those reads and people:read adds emails, so both need reports:read.
 */
export const API_SCOPES = ["usage:write", "reports:read", "rates:read", "people:read"] as const;
export type ApiScope = (typeof API_SCOPES)[number];

export function newApiToken(): { token: string; hash: string; hint: string } {
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  return { token, hash: hashApiToken(token), hint: token.slice(-4) };
}

export function hashApiToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** The token from an Authorization header ("Bearer tt_..."), or null. */
export function bearerToken(header: string | null): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(tt_[A-Za-z0-9_-]{20,100})\s*$/.exec(header);
  return match ? match[1] : null;
}
