import "server-only";
import { readTokenKey } from "./crypto";
import type { OAuthConfig } from "./google";

// Google Calendar is on when GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET and
// CALENDAR_TOKEN_KEY are set. Without them the Time screen shows no calendar controls.

export const CALLBACK_PATH = "/api/google/calendar/callback";

/** The app's public origin: APP_URL, then Vercel's production domain, then the request's origin. */
export function appOrigin(requestOrigin: string): string {
  const configured = process.env.APP_URL?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  // Local development answers on its own origin; production uses the fixed domain.
  if (process.env.NODE_ENV !== "production") return requestOrigin;
  const production = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  return production ? `https://${production}` : requestOrigin;
}

export function calendarEnabled(): boolean {
  return Boolean(process.env.GOOGLE_OAUTH_CLIENT_ID && process.env.GOOGLE_OAUTH_CLIENT_SECRET && readTokenKey());
}

/** The OAuth client and the token key, or null when the feature is off. */
export function calendarConfig(requestOrigin: string): { oauth: OAuthConfig; key: Buffer } | null {
  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET;
  const key = readTokenKey();
  if (!clientId || !clientSecret || !key) return null;
  return { oauth: { clientId, clientSecret, redirectUri: `${appOrigin(requestOrigin)}${CALLBACK_PATH}` }, key };
}
