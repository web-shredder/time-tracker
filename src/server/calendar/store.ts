import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CachedEvent } from "@/domain/gcal/events";
import { createServiceSupabase } from "@/lib/supabase/service";
import { decryptToken, encryptToken } from "./crypto";
import type { TokenSet } from "./google";
import type { Connection, SyncState, SyncStore } from "./sync";

// The token side of calendar_connections and the writes to calendar_events. The API role has no
// privilege on the token columns, so these run with the secret key; every function takes the
// member id from the caller's own session (never from the browser) and touches only that
// member's rows. Tokens are decrypted only here and never leave the server.

const db = (): SupabaseClient => createServiceSupabase();

type Row = {
  member_id: string;
  workspace_id: string;
  google_email: string | null;
  refresh_token_ciphertext: string;
  access_token_ciphertext: string | null;
  access_token_expires_at: string | null;
  scopes: string[];
  calendar_ids: unknown;
  sync_state: unknown;
  needs_reconnect: boolean;
};

export type StoredConnection = Connection & { workspaceId: string; email: string | null; scopes: string[] };

function cleanIds(value: unknown): string[] {
  const ids = Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.length > 0 && v.length <= 1024) : [];
  return ids.length ? ids.slice(0, 20) : ["primary"];
}

/** The member's connection with decrypted tokens, or null. A token that does not decrypt counts as needing a reconnect. */
export async function loadConnection(memberId: string, key: Buffer): Promise<StoredConnection | null> {
  const { data, error } = await db()
    .from("calendar_connections")
    .select("member_id, workspace_id, google_email, refresh_token_ciphertext, access_token_ciphertext, access_token_expires_at, scopes, calendar_ids, sync_state, needs_reconnect")
    .eq("member_id", memberId)
    .maybeSingle<Row>();
  if (error) throw new Error("Could not read the calendar connection.");
  if (!data) return null;
  let refreshToken = "";
  let accessToken: string | null = null;
  let broken = false;
  try {
    refreshToken = decryptToken(data.refresh_token_ciphertext, key, memberId);
    accessToken = data.access_token_ciphertext ? decryptToken(data.access_token_ciphertext, key, memberId) : null;
  } catch {
    broken = true;
  }
  return {
    memberId,
    workspaceId: data.workspace_id,
    email: data.google_email,
    scopes: data.scopes ?? [],
    refreshToken,
    accessToken,
    accessExpiresAt: data.access_token_expires_at,
    calendarIds: cleanIds(data.calendar_ids),
    syncState: (data.sync_state && typeof data.sync_state === "object" ? data.sync_state : {}) as SyncState,
    needsReconnect: data.needs_reconnect || broken,
  };
}

/**
 * Stores the tokens from a completed consent. A reconnect keeps the chosen calendars and the
 * refresh token Google already gave when it does not send a new one.
 */
export async function saveTokens(memberId: string, workspaceId: string, tokens: TokenSet, email: string | null, key: Buffer): Promise<boolean> {
  const existing = await loadConnection(memberId, key).catch(() => null);
  const refreshToken = tokens.refreshToken ?? (existing && !existing.needsReconnect ? existing.refreshToken : null);
  if (!refreshToken) return false;
  const row = {
    member_id: memberId,
    workspace_id: workspaceId,
    google_email: email ?? existing?.email ?? null,
    refresh_token_ciphertext: encryptToken(refreshToken, key, memberId),
    access_token_ciphertext: encryptToken(tokens.accessToken, key, memberId),
    access_token_expires_at: tokens.expiresAt,
    scopes: tokens.scopes,
    needs_reconnect: false,
    last_error: null,
    ...(existing ? {} : { connected_at: new Date().toISOString(), calendar_ids: ["primary"], sync_state: {} }),
  };
  const { error } = await db().from("calendar_connections").upsert(row, { onConflict: "member_id" });
  return !error;
}

/** Deletes the connection and the cached events. Remembered assignments stay. */
export async function deleteConnection(memberId: string): Promise<void> {
  const client = db();
  await client.from("calendar_events").delete().eq("member_id", memberId);
  await client.from("calendar_connections").delete().eq("member_id", memberId);
}

/** Sets the calendars to read, and drops the cached events and read ranges of the others. */
export async function setCalendarIds(memberId: string, ids: string[]): Promise<void> {
  const client = db();
  await client.from("calendar_connections").update({ calendar_ids: ids, sync_state: {} }).eq("member_id", memberId);
  const { data } = await client.from("calendar_events").select("calendar_id").eq("member_id", memberId);
  const gone = [...new Set((data ?? []).map((r) => r.calendar_id as string))].filter((id) => !ids.includes(id));
  if (gone.length) await client.from("calendar_events").delete().eq("member_id", memberId).in("calendar_id", gone);
}

function eventRow(memberId: string, workspaceId: string, e: CachedEvent, fetchedAt: string) {
  return {
    member_id: memberId,
    workspace_id: workspaceId,
    calendar_id: e.calendarId,
    google_event_id: e.googleEventId,
    ical_uid: e.icalUid,
    recurring_event_id: e.recurringEventId,
    title: e.title,
    starts_at: e.startsAt,
    ends_at: e.endsAt,
    all_day: e.allDay,
    free: e.free,
    attendee_count: e.attendeeCount,
    attendee_domains: e.attendeeDomains,
    organizer_email: e.organizerEmail,
    response_status: e.responseStatus,
    updated_at: e.updatedAt,
    fetched_at: fetchedAt,
  };
}

/** The SyncStore for one member, writing with the secret key. */
export function dbStore(memberId: string, workspaceId: string, key: Buffer): SyncStore {
  const client = db();
  const upsert = async (events: CachedEvent[]) => {
    if (events.length === 0) return;
    const now = new Date().toISOString();
    // dismissed_at is not in the row, so a refresh keeps the person's "Not work".
    const { error } = await client
      .from("calendar_events")
      .upsert(events.map((e) => eventRow(memberId, workspaceId, e, now)), { onConflict: "member_id,calendar_id,google_event_id" });
    if (error) throw new Error("Could not save calendar events.");
  };
  return {
    async saveAccess(accessToken, expiresAt) {
      await client
        .from("calendar_connections")
        .update({ access_token_ciphertext: encryptToken(accessToken, key, memberId), access_token_expires_at: expiresAt })
        .eq("member_id", memberId);
    },
    async markReconnect() {
      await client
        .from("calendar_connections")
        .update({ needs_reconnect: true, access_token_ciphertext: null, last_error: "Google refused the saved access." })
        .eq("member_id", memberId);
    },
    async replaceWindow(calendarId, timeMin, timeMax, events) {
      const keep = new Set(events.map((e) => e.googleEventId));
      const { data } = await client
        .from("calendar_events")
        .select("google_event_id")
        .eq("member_id", memberId)
        .eq("calendar_id", calendarId)
        .gte("starts_at", timeMin)
        .lt("starts_at", timeMax);
      const stale = (data ?? []).map((r) => r.google_event_id as string).filter((id) => !keep.has(id));
      for (let i = 0; i < stale.length; i += 100) {
        await client.from("calendar_events").delete().eq("member_id", memberId).eq("calendar_id", calendarId).in("google_event_id", stale.slice(i, i + 100));
      }
      await upsert(events);
    },
    async applyDelta(calendarId, upserts, deleteIds) {
      for (let i = 0; i < deleteIds.length; i += 100) {
        await client.from("calendar_events").delete().eq("member_id", memberId).eq("calendar_id", calendarId).in("google_event_id", deleteIds.slice(i, i + 100));
      }
      await upsert(upserts);
    },
    async saveSyncState(state, lastError, syncedAt) {
      await client.from("calendar_connections").update({ sync_state: state, last_error: lastError, last_synced_at: syncedAt }).eq("member_id", memberId);
    },
  };
}
