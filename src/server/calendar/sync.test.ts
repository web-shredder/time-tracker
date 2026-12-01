import { describe, expect, it } from "vitest";
import type { CachedEvent } from "@/domain/gcal/events";
import {
  EVENTS_DELTA,
  EVENTS_PAGE_1,
  EVENTS_PAGE_2,
  INVALID_GRANT,
  TOKEN_EXCHANGE,
  TOKEN_REFRESH,
  UNAUTHENTICATED,
} from "../../../tests/fixtures/google-calendar";
import { authUrl, exchangeCode, revokeToken, SCOPE_EVENTS, type Fetch } from "./google";
import { STALE_MS, syncRange, type Connection, type SyncState, type SyncStore } from "./sync";

const cfg = { clientId: "client-id.apps.googleusercontent.com", clientSecret: "secret", redirectUri: "https://time.example.com/api/google/calendar/callback" };
const NOW = Date.parse("2026-11-30T18:00:00Z");
const range = { timeMin: "2026-11-30T06:00:00.000Z", timeMax: "2026-12-07T06:00:00.000Z", windowKey: "2026-11-30..2026-12-06" };

type Call = { url: string; init?: RequestInit };

/** A fetch that answers from a list of handlers in order and records each call. */
function fakeFetch(handlers: ((call: Call) => { status?: number; body: unknown })[]) {
  const calls: Call[] = [];
  const f: Fetch = async (url, init) => {
    const call = { url, init };
    calls.push(call);
    const h = handlers.shift();
    if (!h) throw new Error(`Unexpected request ${url}`);
    const { status = 200, body } = h(call);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  return { f, calls };
}

function memoryStore() {
  const events = new Map<string, CachedEvent>();
  const log = { reconnect: false, access: [] as string[], state: null as SyncState | null, lastError: null as string | null };
  const store: SyncStore = {
    async saveAccess(token) {
      log.access.push(token);
    },
    async markReconnect() {
      log.reconnect = true;
    },
    async replaceWindow(calendarId, timeMin, timeMax, list) {
      for (const [k, e] of events) if (e.calendarId === calendarId && e.startsAt >= timeMin && e.startsAt < timeMax) events.delete(k);
      for (const e of list) events.set(`${calendarId}|${e.googleEventId}`, e);
    },
    async applyDelta(calendarId, upserts, deleteIds) {
      for (const id of deleteIds) events.delete(`${calendarId}|${id}`);
      for (const e of upserts) events.set(`${calendarId}|${e.googleEventId}`, e);
    },
    async saveSyncState(state, lastError) {
      log.state = state;
      log.lastError = lastError;
    },
  };
  return { store, events, log };
}

function conn(patch: Partial<Connection> = {}): Connection {
  return {
    memberId: "member-1",
    refreshToken: "1//example-refresh",
    accessToken: "ya29.example-access-1",
    accessExpiresAt: new Date(NOW + 30 * 60_000).toISOString(),
    calendarIds: ["primary"],
    syncState: {},
    needsReconnect: false,
    ...patch,
  };
}

const ok = (body: unknown) => () => ({ body });

describe("authUrl", () => {
  it("asks for offline access to read events only, with PKCE, the state and the person's email", () => {
    const url = new URL(authUrl(cfg, { state: "s", challenge: "c", loginHint: "person@agency.example", scopes: [SCOPE_EVENTS], consent: true }));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: cfg.clientId,
      redirect_uri: cfg.redirectUri,
      response_type: "code",
      scope: "https://www.googleapis.com/auth/calendar.events.readonly",
      access_type: "offline",
      include_granted_scopes: "true",
      state: "s",
      code_challenge: "c",
      code_challenge_method: "S256",
      prompt: "consent",
      login_hint: "person@agency.example",
    });
  });
});

describe("exchangeCode", () => {
  it("sends the code and verifier and reads the tokens, scopes and email", async () => {
    const { f, calls } = fakeFetch([ok(TOKEN_EXCHANGE)]);
    const t = await exchangeCode(f, cfg, "code-1", "verifier-1", NOW);
    expect(t).toMatchObject({ accessToken: "ya29.example-access-1", refreshToken: "1//example-refresh", email: "person@agency.example" });
    expect(t.scopes).toContain(SCOPE_EVENTS);
    expect(t.expiresAt).toBe(new Date(NOW + 3599_000).toISOString());
    const body = new URLSearchParams(String(calls[0].init?.body));
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code_verifier")).toBe("verifier-1");
    expect(body.get("redirect_uri")).toBe(cfg.redirectUri);
  });
});

describe("revokeToken", () => {
  it("posts the token to Google's revoke endpoint", async () => {
    const { f, calls } = fakeFetch([ok({})]);
    expect(await revokeToken(f, "1//example-refresh")).toBe(true);
    expect(calls[0].url).toBe("https://oauth2.googleapis.com/revoke");
    expect(String(calls[0].init?.body)).toBe("token=1%2F%2Fexample-refresh");
  });
});

describe("syncRange", () => {
  it("reads every page, expands recurring instances, and keeps only events the app may suggest", async () => {
    const { f, calls } = fakeFetch([ok(EVENTS_PAGE_1), ok(EVENTS_PAGE_2)]);
    const { store, events, log } = memoryStore();
    const r = await syncRange({ fetch: f, cfg, conn: conn(), store, ...range, now: NOW });
    expect(r).toEqual({ status: "synced", fetched: 6 });

    const first = new URL(calls[0].url);
    expect(first.pathname).toBe("/calendar/v3/calendars/primary/events");
    expect(first.searchParams.get("singleEvents")).toBe("true");
    expect(first.searchParams.get("timeMin")).toBe(range.timeMin);
    expect(first.searchParams.get("updatedMin")).toBeNull();
    expect(calls[0].init?.headers).toMatchObject({ authorization: "Bearer ya29.example-access-1" });
    expect(new URL(calls[1].url).searchParams.get("pageToken")).toBe("page-2");

    // Declined, cancelled and out of office are not cached; all-day is, marked.
    expect([...events.keys()].sort()).toEqual(["primary|allday1", "primary|weekly_20261130T160000Z", "primary|weekly_20261207T160000Z"]);
    expect(events.get("primary|allday1")?.allDay).toBe(true);
    // A New York instance is stored as the same instant.
    expect(events.get("primary|weekly_20261207T160000Z")).toMatchObject({ startsAt: "2026-12-02T16:00:00.000Z", responseStatus: "needsAction", recurringEventId: "weekly" });
    expect(log.state).toEqual({ primary: { [range.windowKey]: new Date(NOW).toISOString() } });
  });

  it("does not call Google again while the range is fresh", async () => {
    const { f, calls } = fakeFetch([]);
    const { store } = memoryStore();
    const fresh = conn({ syncState: { primary: { [range.windowKey]: new Date(NOW - STALE_MS + 1000).toISOString() } } });
    expect(await syncRange({ fetch: f, cfg, conn: fresh, store, ...range, now: NOW })).toEqual({ status: "fresh", fetched: 0 });
    expect(calls).toHaveLength(0);
  });

  it("asks only for changes after the first read, and applies moves and cancellations", async () => {
    const { f: f1 } = fakeFetch([ok(EVENTS_PAGE_1), ok(EVENTS_PAGE_2)]);
    const mem = memoryStore();
    const c = conn();
    await syncRange({ fetch: f1, cfg, conn: c, store: mem.store, ...range, now: NOW });

    const later = NOW + STALE_MS + 1000;
    const { f: f2, calls } = fakeFetch([ok(EVENTS_DELTA)]);
    await syncRange({ fetch: f2, cfg, conn: c, store: mem.store, ...range, now: later });
    const url = new URL(calls[0].url);
    expect(url.searchParams.get("updatedMin")).toBe(new Date(NOW - 2 * 60_000).toISOString());
    expect(url.searchParams.get("showDeleted")).toBe("true");
    expect(mem.events.has("primary|allday1")).toBe(false);
    expect(mem.events.get("primary|weekly_20261130T160000Z")?.startsAt).toBe("2026-11-30T16:15:00.000Z");
  });

  it("refreshes an expired access token first and saves the new one", async () => {
    const { f, calls } = fakeFetch([ok(TOKEN_REFRESH), ok({ items: [] })]);
    const { store, log } = memoryStore();
    const r = await syncRange({ fetch: f, cfg, conn: conn({ accessExpiresAt: new Date(NOW - 1).toISOString() }), store, ...range, now: NOW });
    expect(r.status).toBe("synced");
    expect(calls[0].url).toBe("https://oauth2.googleapis.com/token");
    expect(new URLSearchParams(String(calls[0].init?.body)).get("grant_type")).toBe("refresh_token");
    expect(calls[1].init?.headers).toMatchObject({ authorization: "Bearer ya29.example-access-2" });
    expect(log.access).toEqual(["ya29.example-access-2"]);
  });

  it("refreshes once when Google refuses the stored access token", async () => {
    const { f } = fakeFetch([() => ({ status: 401, body: UNAUTHENTICATED }), ok(TOKEN_REFRESH), ok({ items: [] })]);
    const { store } = memoryStore();
    expect((await syncRange({ fetch: f, cfg, conn: conn(), store, ...range, now: NOW })).status).toBe("synced");
  });

  it("marks the connection for reconnecting when the refresh token was revoked", async () => {
    const { f } = fakeFetch([() => ({ status: 400, body: INVALID_GRANT })]);
    const { store, log, events } = memoryStore();
    const r = await syncRange({ fetch: f, cfg, conn: conn({ accessToken: null }), store, ...range, now: NOW });
    expect(r.status).toBe("reconnect");
    expect(log.reconnect).toBe(true);
    expect(events.size).toBe(0);
  });

  it("does nothing for a connection that needs reconnecting", async () => {
    const { f, calls } = fakeFetch([]);
    const { store } = memoryStore();
    expect((await syncRange({ fetch: f, cfg, conn: conn({ needsReconnect: true }), store, ...range, now: NOW })).status).toBe("reconnect");
    expect(calls).toHaveLength(0);
  });

  it("records a calendar Google refuses and reads the others", async () => {
    const { f } = fakeFetch([() => ({ status: 404, body: { error: { errors: [{ reason: "notFound" }] } } }), ok({ items: [] })]);
    const { store, log } = memoryStore();
    const r = await syncRange({ fetch: f, cfg, conn: conn({ calendarIds: ["gone@example.com", "primary"] }), store, ...range, now: NOW });
    expect(r.status).toBe("synced");
    expect(log.lastError).toBe("gone@example.com: 404 notFound");
    expect(Object.keys(log.state ?? {})).toEqual(["primary"]);
  });
});
