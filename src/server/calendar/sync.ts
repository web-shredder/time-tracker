// Reads a person's Google Calendar events for a range into the cache (calendar_events), with
// the storage passed in so tests can run it against recorded response shapes.
//
// Quota: each calendar and range is fetched at most once every STALE_MS unless the person asks
// for a refresh. The first read of a range lists every event in it; later reads ask only for
// events changed since the last read (updatedMin, with cancelled events), so an unchanged week
// costs one small request per calendar. A manual refresh lists the range again in full.

import { parseGoogleEvent, type CachedEvent } from "@/domain/gcal/events";
import { GoogleError, listEvents, refreshAccess, type Fetch, type OAuthConfig } from "./google";

export const STALE_MS = 5 * 60_000;
/** Ranges remembered per calendar in sync_state. */
const MAX_WINDOWS = 24;
/** updatedMin starts this long before the last read, so an edit made during the read is not missed. */
const OVERLAP_MS = 2 * 60_000;

export type SyncState = Record<string, Record<string, string>>;

export type Connection = {
  memberId: string;
  refreshToken: string;
  accessToken: string | null;
  accessExpiresAt: string | null;
  calendarIds: string[];
  syncState: SyncState;
  needsReconnect: boolean;
};

export type SyncStore = {
  saveAccess(accessToken: string, expiresAt: string): Promise<void>;
  markReconnect(): Promise<void>;
  /** Replaces the cached events of one calendar that start in [timeMin, timeMax) with these. */
  replaceWindow(calendarId: string, timeMin: string, timeMax: string, events: CachedEvent[]): Promise<void>;
  applyDelta(calendarId: string, upserts: CachedEvent[], deleteIds: string[]): Promise<void>;
  saveSyncState(state: SyncState, lastError: string | null, syncedAt: string): Promise<void>;
};

export type SyncResult = { status: "synced" | "fresh" | "reconnect" | "error"; fetched: number; error?: string };

/** A usable access token: the stored one while it has a minute left, else a refreshed one. */
export async function accessTokenFor(
  f: Fetch,
  cfg: OAuthConfig,
  conn: Connection,
  store: SyncStore,
  now: number,
  forceRefresh = false,
): Promise<{ ok: true; token: string } | { ok: false; reconnect: boolean }> {
  if (!forceRefresh && conn.accessToken && conn.accessExpiresAt && Date.parse(conn.accessExpiresAt) - 60_000 > now) {
    return { ok: true, token: conn.accessToken };
  }
  const r = await refreshAccess(f, cfg, conn.refreshToken, now);
  if (!r.ok) {
    if (r.revoked) await store.markReconnect();
    return { ok: false, reconnect: r.revoked };
  }
  conn.accessToken = r.accessToken;
  conn.accessExpiresAt = r.expiresAt;
  await store.saveAccess(r.accessToken, r.expiresAt);
  return { ok: true, token: r.accessToken };
}

function trimWindows(windows: Record<string, string>): Record<string, string> {
  const entries = Object.entries(windows).sort((a, b) => b[1].localeCompare(a[1]));
  return Object.fromEntries(entries.slice(0, MAX_WINDOWS));
}

export async function syncRange(opts: {
  fetch: Fetch;
  cfg: OAuthConfig;
  conn: Connection;
  store: SyncStore;
  /** ISO instants. */
  timeMin: string;
  timeMax: string;
  /** Names the range in sync_state, such as "2026-11-30..2026-12-06". */
  windowKey: string;
  force?: boolean;
  now?: number;
}): Promise<SyncResult> {
  const { fetch: f, cfg, conn, store, timeMin, timeMax, windowKey } = opts;
  const now = opts.now ?? Date.now();
  if (conn.needsReconnect) return { status: "reconnect", fetched: 0 };

  const due = conn.calendarIds.filter((id) => {
    const last = conn.syncState[id]?.[windowKey];
    return opts.force || !last || now - Date.parse(last) >= STALE_MS;
  });
  if (due.length === 0) return { status: "fresh", fetched: 0 };

  let auth = await accessTokenFor(f, cfg, conn, store, now);
  if (!auth.ok) return auth.reconnect ? { status: "reconnect", fetched: 0 } : { status: "error", fetched: 0, error: "Google did not answer." };

  const state: SyncState = { ...conn.syncState };
  const startedAt = new Date(now).toISOString();
  let fetched = 0;
  let read = 0;
  let lastError: string | null = null;

  for (const calendarId of due) {
    const last = opts.force ? undefined : conn.syncState[calendarId]?.[windowKey];
    const updatedMin = last ? new Date(Date.parse(last) - OVERLAP_MS).toISOString() : undefined;
    let page;
    try {
      try {
        page = await listEvents(f, auth.token, calendarId, { timeMin, timeMax, updatedMin });
      } catch (error) {
        // An access token Google no longer accepts: refresh once and try again.
        if (!(error instanceof GoogleError) || error.status !== 401) throw error;
        auth = await accessTokenFor(f, cfg, conn, store, now, true);
        if (!auth.ok) return auth.reconnect ? { status: "reconnect", fetched } : { status: "error", fetched, error: "Google did not answer." };
        page = await listEvents(f, auth.token, calendarId, { timeMin, timeMax, updatedMin });
      }
    } catch (error) {
      // 404: the calendar was removed or unshared; 403: no access or quota. Keep the others going.
      lastError = error instanceof GoogleError ? `${calendarId}: ${error.status} ${error.code}` : `${calendarId}: request failed`;
      continue;
    }

    const keep: CachedEvent[] = [];
    const drop: string[] = [];
    for (const item of page.items) {
      const parsed = parseGoogleEvent(item, calendarId);
      if (parsed) keep.push(parsed);
      else if (typeof item.id === "string") drop.push(item.id);
    }
    if (updatedMin) await store.applyDelta(calendarId, keep, drop);
    else await store.replaceWindow(calendarId, timeMin, timeMax, keep);
    fetched += page.items.length;
    read += 1;
    state[calendarId] = trimWindows({ ...(state[calendarId] ?? {}), [windowKey]: startedAt });
  }

  // Calendars the person no longer reads drop out of the state.
  for (const id of Object.keys(state)) if (!conn.calendarIds.includes(id)) delete state[id];
  conn.syncState = state;
  await store.saveSyncState(state, lastError, startedAt);
  return lastError && read === 0 ? { status: "error", fetched, error: lastError } : { status: "synced", fetched };
}
