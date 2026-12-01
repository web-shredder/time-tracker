import "server-only";
import { decryptToken, encryptToken, subKey } from "./crypto";

// The short-lived cookie that carries the PKCE verifier and the state's nonce from the start
// route to the callback. It is encrypted with a key derived from CALENDAR_TOKEN_KEY and bound to
// the member id, httpOnly, limited to the /api/google/calendar path, and deleted by the callback.

export const OAUTH_COOKIE = "tt_gcal_oauth";
export const OAUTH_COOKIE_PATH = "/api/google/calendar";

export function sealCookie(value: { n: string; v: string }, key: Buffer, memberId: string): string {
  return encryptToken(JSON.stringify(value), subKey(key, "cookie"), memberId);
}

export function openCookie(sealed: string | undefined, key: Buffer, memberId: string): { n: string; v: string } | null {
  if (!sealed) return null;
  try {
    const parsed = JSON.parse(decryptToken(sealed, subKey(key, "cookie"), memberId)) as { n?: unknown; v?: unknown };
    return typeof parsed.n === "string" && typeof parsed.v === "string" ? { n: parsed.n, v: parsed.v } : null;
  } catch {
    return null;
  }
}

export const stateKey = (key: Buffer) => subKey(key, "state");

export function cookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: OAUTH_COOKIE_PATH,
    maxAge,
  };
}
