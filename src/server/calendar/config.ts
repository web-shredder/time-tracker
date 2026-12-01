import "server-only";
import { trustedOrigin } from "@/server/email/origin";
import { readTokenKey } from "./crypto";
import type { OAuthConfig } from "./google";

// Google Calendar is on when GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET and
// CALENDAR_TOKEN_KEY are set. Without them the Time screen shows no calendar controls.

export const CALLBACK_PATH = "/api/google/calendar/callback";

/**
 * The app's public origin for the OAuth redirect and the redirects after it: APP_URL, then
 * Vercel's production domain (src/server/email/origin.ts). The request's own origin is used only
 * outside production, because its Host header can be forged. Null in production without either.
 */
export function appOrigin(requestOrigin: string): string | null {
  let host: { host: string | null; proto: string | null } | undefined;
  try {
    const u = new URL(requestOrigin);
    host = { host: u.host, proto: u.protocol.replace(":", "") };
  } catch {
    host = undefined;
  }
  return trustedOrigin(process.env, host);
}

export function calendarEnabled(): boolean {
  return Boolean(process.env.GOOGLE_OAUTH_CLIENT_ID && process.env.GOOGLE_OAUTH_CLIENT_SECRET && readTokenKey());
}

/** The OAuth client and the token key, or null when the feature is off or no origin is trusted. */
export function calendarConfig(requestOrigin: string): { oauth: OAuthConfig; key: Buffer } | null {
  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET;
  const key = readTokenKey();
  if (!clientId || !clientSecret || !key) return null;
  // Server code that only refreshes tokens passes "" and needs no redirect; the OAuth routes pass
  // the request's origin and get null without a trusted one.
  const origin = requestOrigin === "" ? (trustedOrigin(process.env) ?? "") : appOrigin(requestOrigin);
  if (origin === null) return null;
  return { oauth: { clientId, clientSecret, redirectUri: `${origin}${CALLBACK_PATH}` }, key };
}
