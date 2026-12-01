// Google OAuth and Calendar API calls, with the fetch function passed in so tests can replay
// recorded response shapes. Endpoints and parameters follow Google's documentation for the
// web server OAuth flow (developers.google.com/identity/protocols/oauth2/web-server) and the
// Calendar API v3 (events.list, calendarList.list). Tokens are never logged.

import type { GoogleEvent } from "@/domain/gcal/events";

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
export const API = "https://www.googleapis.com/calendar/v3";

/** Read events on the person's calendars. The only scope the connect flow asks for. */
export const SCOPE_EVENTS = "https://www.googleapis.com/auth/calendar.events.readonly";
/** Read the list of calendars the person subscribes to. Asked for only when they choose other calendars. */
export const SCOPE_CALENDAR_LIST = "https://www.googleapis.com/auth/calendar.calendarlist.readonly";

export type OAuthConfig = { clientId: string; clientSecret: string; redirectUri: string };

export type TokenSet = {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string;
  scopes: string[];
  /** The Google account's email, when Google returned an id_token with one. */
  email: string | null;
};

export class GoogleError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`Google answered ${status} ${code}`);
  }
}

export function authUrl(
  cfg: OAuthConfig,
  opts: { state: string; challenge: string; loginHint: string | null; scopes: string[]; consent: boolean },
): string {
  const url = new URL(AUTH_URL);
  url.searchParams.set("client_id", cfg.clientId);
  url.searchParams.set("redirect_uri", cfg.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", opts.scopes.join(" "));
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("state", opts.state);
  url.searchParams.set("code_challenge", opts.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  // A refresh token is returned only on consent; ask for it on a first connect and a reconnect.
  if (opts.consent) url.searchParams.set("prompt", "consent");
  if (opts.loginHint) url.searchParams.set("login_hint", opts.loginHint);
  return url.toString();
}

function emailFromIdToken(idToken: unknown): string | null {
  if (typeof idToken !== "string") return null;
  const part = idToken.split(".")[1];
  if (!part) return null;
  try {
    const claims = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as { email?: unknown };
    return typeof claims.email === "string" ? claims.email : null;
  } catch {
    return null;
  }
}

async function tokenRequest(f: Fetch, body: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await f(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new GoogleError(res.status, typeof json.error === "string" ? json.error : "token_error");
  return json;
}

function readTokens(json: Record<string, unknown>, now: number): Omit<TokenSet, "refreshToken" | "email"> {
  if (typeof json.access_token !== "string") throw new GoogleError(500, "no_access_token");
  const expiresIn = typeof json.expires_in === "number" ? json.expires_in : 3600;
  return {
    accessToken: json.access_token,
    expiresAt: new Date(now + expiresIn * 1000).toISOString(),
    scopes: typeof json.scope === "string" ? json.scope.split(" ").filter(Boolean) : [],
  };
}

/** Exchanges the authorization code (with the PKCE verifier) for tokens. */
export async function exchangeCode(f: Fetch, cfg: OAuthConfig, code: string, verifier: string, now = Date.now()): Promise<TokenSet> {
  const json = await tokenRequest(f, {
    code,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    redirect_uri: cfg.redirectUri,
    grant_type: "authorization_code",
    code_verifier: verifier,
  });
  return {
    ...readTokens(json, now),
    refreshToken: typeof json.refresh_token === "string" ? json.refresh_token : null,
    email: emailFromIdToken(json.id_token),
  };
}

/**
 * A new access token from the refresh token. `revoked` is true when Google answers invalid_grant:
 * the person revoked access, the token expired, or it was replaced; only a reconnect helps.
 */
export async function refreshAccess(
  f: Fetch,
  cfg: OAuthConfig,
  refreshToken: string,
  now = Date.now(),
): Promise<{ ok: true; accessToken: string; expiresAt: string; scopes: string[] } | { ok: false; revoked: boolean }> {
  try {
    const json = await tokenRequest(f, {
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    });
    return { ok: true, ...readTokens(json, now) };
  } catch (error) {
    return { ok: false, revoked: error instanceof GoogleError && (error.code === "invalid_grant" || error.code === "unauthorized_client") };
  }
}

/** Revokes a token at Google. Revoking the refresh token also revokes its access tokens. */
export async function revokeToken(f: Fetch, token: string): Promise<boolean> {
  try {
    const res = await f(REVOKE_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
    });
    // 400 invalid_token: already revoked or expired, which is the outcome wanted.
    return res.ok || res.status === 400;
  } catch {
    return false;
  }
}

async function apiGet(f: Fetch, accessToken: string, url: string): Promise<Record<string, unknown>> {
  const res = await f(url, { headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" } });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const err = json.error as { status?: string; errors?: { reason?: string }[] } | undefined;
    throw new GoogleError(res.status, err?.errors?.[0]?.reason ?? err?.status ?? "api_error");
  }
  return json;
}

/** Most pages read for one calendar and range: 10 pages of 250 events. */
const MAX_PAGES = 10;

export type EventsPage = { items: GoogleEvent[]; summary: string | null };

/**
 * Events on one calendar that overlap [timeMin, timeMax), with recurring events expanded into
 * instances. With updatedMin, only events changed since then, cancelled ones included.
 */
export async function listEvents(
  f: Fetch,
  accessToken: string,
  calendarId: string,
  query: { timeMin: string; timeMax: string; updatedMin?: string },
): Promise<EventsPage> {
  const items: GoogleEvent[] = [];
  let summary: string | null = null;
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(`${API}/calendars/${encodeURIComponent(calendarId)}/events`);
    url.searchParams.set("singleEvents", "true");
    url.searchParams.set("orderBy", "startTime");
    url.searchParams.set("timeMin", query.timeMin);
    url.searchParams.set("timeMax", query.timeMax);
    url.searchParams.set("maxResults", "250");
    url.searchParams.set(
      "fields",
      "summary,nextPageToken,items(id,status,summary,start,end,transparency,eventType,attendees(email,self,responseStatus,resource),organizer(email,self),recurringEventId,iCalUID,updated)",
    );
    if (query.updatedMin) {
      url.searchParams.set("updatedMin", query.updatedMin);
      url.searchParams.set("showDeleted", "true");
    }
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const json = await apiGet(f, accessToken, url.toString());
    if (Array.isArray(json.items)) items.push(...(json.items as GoogleEvent[]));
    if (summary === null && typeof json.summary === "string") summary = json.summary;
    pageToken = typeof json.nextPageToken === "string" ? json.nextPageToken : undefined;
    if (!pageToken) break;
  }
  return { items, summary };
}

export type GoogleCalendar = { id: string; name: string; primary: boolean };

/** The calendars the person subscribes to. Needs SCOPE_CALENDAR_LIST. */
export async function listCalendars(f: Fetch, accessToken: string): Promise<GoogleCalendar[]> {
  const out: GoogleCalendar[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 5; page++) {
    const url = new URL(`${API}/users/me/calendarList`);
    url.searchParams.set("maxResults", "250");
    url.searchParams.set("minAccessRole", "reader");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const json = await apiGet(f, accessToken, url.toString());
    for (const c of (json.items as { id?: string; summary?: string; summaryOverride?: string; primary?: boolean }[] | undefined) ?? []) {
      if (typeof c.id !== "string") continue;
      out.push({ id: c.id, name: (c.summaryOverride ?? c.summary ?? c.id).slice(0, 200), primary: c.primary === true });
    }
    pageToken = typeof json.nextPageToken === "string" ? json.nextPageToken : undefined;
    if (!pageToken) break;
  }
  return out.sort((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name));
}

/**
 * The name of the person's primary calendar, which Google sets to the account's email address.
 * Used for the connected account's email when the token response carries no id_token.
 */
export async function primaryCalendarName(f: Fetch, accessToken: string): Promise<string | null> {
  try {
    const url = new URL(`${API}/calendars/primary/events`);
    url.searchParams.set("maxResults", "1");
    url.searchParams.set("fields", "summary");
    const json = await apiGet(f, accessToken, url.toString());
    return typeof json.summary === "string" ? json.summary.slice(0, 320) : null;
  } catch {
    return null;
  }
}
