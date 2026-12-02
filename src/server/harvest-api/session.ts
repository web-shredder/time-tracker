import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { decryptToken, encryptToken, readTokenKey, subKey } from "@/server/calendar/crypto";
import { supabasePublishableKey, supabaseUrl } from "@/lib/supabase/env";
import { createServiceSupabase } from "@/lib/supabase/service";

// A Supabase session for the person a token acts as, so /api/v2 reads and writes run under
// row-level security exactly as that person in the app.
//
// How: the secret key asks the auth server for a one-time sign-in link for the person
// (auth.admin.generateLink, which sends no email), and the link's hashed token is exchanged at
// once for a session (verifyOtp). Nothing leaves the server. The session's access token lasts an
// hour; it is kept encrypted (AES-256-GCM with a key derived from CALENDAR_TOKEN_KEY, the token id
// as additional data) in api_token_sessions, which only the service role reads, and in memory, and
// renewed with its refresh token a few minutes before it expires. A revoked token's row is deleted
// by a trigger, and the token is checked on every request before its session is used, so a
// revoked token stops at once even while its session would still be valid.
//
// What the person sees: an API request counts as a sign-in on their account (last sign-in time).

const MARGIN_MS = 5 * 60_000;

type Stored = { access: string; refresh: string; expiresAt: number; userId: string };

const memory = new Map<string, Stored>();

function key(): Buffer {
  const k = readTokenKey();
  if (!k) throw new Error("CALENDAR_TOKEN_KEY is missing; the API cannot keep sessions.");
  return subKey(k, "api-session");
}

function anonClient(): SupabaseClient {
  return createClient(supabaseUrl(), supabasePublishableKey(), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

/** A client that sends this access token, so the database sees the person. */
export function clientFor(accessToken: string): SupabaseClient {
  return createClient(supabaseUrl(), supabasePublishableKey(), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
}

async function readStored(tokenId: string, userId: string): Promise<Stored | null> {
  const db = createServiceSupabase();
  const { data } = await db.from("api_token_sessions").select("ciphertext, expires_at").eq("token_id", tokenId).maybeSingle();
  if (!data) return null;
  try {
    const parsed = JSON.parse(decryptToken(String(data.ciphertext), key(), tokenId)) as Stored;
    // A session minted for another account (the person's sign-in changed) is not used.
    return parsed.userId === userId ? parsed : null;
  } catch {
    return null;
  }
}

async function writeStored(tokenId: string, s: Stored): Promise<void> {
  const db = createServiceSupabase();
  await db.from("api_token_sessions").upsert(
    { token_id: tokenId, ciphertext: encryptToken(JSON.stringify(s), key(), tokenId), expires_at: new Date(s.expiresAt).toISOString(), updated_at: new Date().toISOString() },
    { onConflict: "token_id" },
  );
}

async function mint(userId: string): Promise<Stored> {
  const admin = createServiceSupabase();
  const { data: user, error: userError } = await admin.auth.admin.getUserById(userId);
  const email = user?.user?.email;
  if (userError || !email) throw new Error("The token's person has no sign-in.");
  const { data: link, error: linkError } = await admin.auth.admin.generateLink({ type: "magiclink", email });
  const hashed = link?.properties?.hashed_token;
  if (linkError || !hashed) throw new Error("A session could not be started.");
  const { data, error } = await anonClient().auth.verifyOtp({ type: "magiclink", token_hash: hashed });
  if (error || !data.session || data.session.user.id !== userId) throw new Error("A session could not be started.");
  return { access: data.session.access_token, refresh: data.session.refresh_token, expiresAt: (data.session.expires_at ?? 0) * 1000, userId };
}

async function renew(s: Stored): Promise<Stored | null> {
  const { data, error } = await anonClient().auth.refreshSession({ refresh_token: s.refresh });
  if (error || !data.session || data.session.user.id !== s.userId) return null;
  return { access: data.session.access_token, refresh: data.session.refresh_token, expiresAt: (data.session.expires_at ?? 0) * 1000, userId: s.userId };
}

/** The access token for the token's person, from memory, the store, a renewal or a new sign-in. */
export async function accessTokenFor(tokenId: string, userId: string, now = Date.now()): Promise<string> {
  const fresh = (s: Stored | null | undefined): s is Stored => !!s && s.userId === userId && s.expiresAt - MARGIN_MS > now;
  const cached = memory.get(tokenId);
  if (fresh(cached)) return cached.access;
  const stored = cached ?? (await readStored(tokenId, userId));
  if (fresh(stored)) {
    memory.set(tokenId, stored);
    return stored.access;
  }
  const next = (stored ? await renew(stored) : null) ?? (await mint(userId));
  memory.set(tokenId, next);
  await writeStored(tokenId, next);
  if (memory.size > 1000) memory.delete(memory.keys().next().value as string);
  return next.access;
}

/** Forgets a token's session in this instance (after a 401 from the database, for example). */
export function forgetSession(tokenId: string): void {
  memory.delete(tokenId);
}
