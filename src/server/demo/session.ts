import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { supabasePublishableKey, supabaseUrl } from "@/lib/supabase/env";
import { createServiceSupabase } from "@/lib/supabase/service";

// The demo identity's Supabase session (docs/setup/DEMO.md). The demo workspace's owner member is
// linked to a sign-in at a reserved example address; the server signs in as it and reads the demo
// with that session, so row-level security applies exactly as for an owner and the database refuses
// every write it tries (migration 0057). Visitors never receive this session: their browser holds
// only the signed demo cookie.
//
// How: the secret key asks the auth server for a one-time sign-in link (auth.admin.generateLink,
// which sends no email), exchanged at once for a session (verifyOtp), as the /api/v2 sessions are
// made. The session is kept in this instance's memory only and renewed with its refresh token a few
// minutes before the access token expires, so each server instance holds one session; the daily
// refresh (src/server/demo/refresh.ts) signs out the others.

const MARGIN_MS = 5 * 60_000;
const IDENTITY_TTL_MS = 60_000;

export type DemoIdentity = { workspaceId: string; slug: string; name: string; userId: string; email: string };

type Held = { access: string; refresh: string; expiresAt: number; userId: string };

let identityCache: { value: DemoIdentity | null; at: number } | null = null;
let held: Held | null = null;
let pending: Promise<Held> | null = null;

function anonClient(): SupabaseClient {
  return createClient(supabaseUrl(), supabasePublishableKey(), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

/** A client that sends this access token, so the database sees the demo identity. */
function clientFor(accessToken: string): SupabaseClient {
  return createClient(supabaseUrl(), supabasePublishableKey(), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
}

/** The public demo's workspace and identity, or null when no workspace is the public demo. */
export async function demoIdentity(now = Date.now()): Promise<DemoIdentity | null> {
  if (identityCache && now - identityCache.at < IDENTITY_TTL_MS) return identityCache.value;
  if (!process.env.SUPABASE_SECRET_KEY) return null;
  const { data, error } = await createServiceSupabase().rpc("public_demo_identity");
  if (error) {
    // Before migration 0057 is applied the function does not exist: no demo.
    console.error("Could not read the public demo", error.code);
    identityCache = { value: null, at: now };
    return null;
  }
  const row = (Array.isArray(data) ? data[0] : null) as Record<string, unknown> | null;
  const value = row
    ? { workspaceId: String(row.workspace_id), slug: String(row.slug), name: String(row.name), userId: String(row.user_id), email: String(row.email) }
    : null;
  identityCache = { value, at: now };
  return value;
}

async function mint(identity: DemoIdentity): Promise<Held> {
  const admin = createServiceSupabase();
  const { data: link, error: linkError } = await admin.auth.admin.generateLink({ type: "magiclink", email: identity.email });
  const hashed = link?.properties?.hashed_token;
  if (linkError || !hashed) throw new Error("The demo session could not be started.");
  const { data, error } = await anonClient().auth.verifyOtp({ type: "magiclink", token_hash: hashed });
  if (error || !data.session || data.session.user.id !== identity.userId) throw new Error("The demo session could not be started.");
  return { access: data.session.access_token, refresh: data.session.refresh_token, expiresAt: (data.session.expires_at ?? 0) * 1000, userId: identity.userId };
}

async function renew(h: Held): Promise<Held | null> {
  const { data, error } = await anonClient().auth.refreshSession({ refresh_token: h.refresh });
  if (error || !data.session || data.session.user.id !== h.userId) return null;
  return { access: data.session.access_token, refresh: data.session.refresh_token, expiresAt: (data.session.expires_at ?? 0) * 1000, userId: h.userId };
}

/** The demo identity's access token: held, renewed, or a new sign-in. One at a time per instance. */
async function accessToken(identity: DemoIdentity, now = Date.now()): Promise<string> {
  if (held && held.userId === identity.userId && held.expiresAt - MARGIN_MS > now) return held.access;
  pending ??= (async () => {
    const last = held && held.userId === identity.userId ? held : null;
    return (last ? await renew(last) : null) ?? (await mint(identity));
  })().finally(() => {
    pending = null;
  });
  held = await pending;
  return held.access;
}

/** A Supabase client acting as the demo identity, for the demo workspace with this slug; null when that is not the demo. */
export async function demoClient(slug: string): Promise<{ client: SupabaseClient; identity: DemoIdentity } | null> {
  const identity = await demoIdentity();
  if (!identity || identity.slug !== slug) return null;
  return { client: clientFor(await accessToken(identity)), identity };
}

/** Forgets the held session and identity in this instance (after the daily refresh). */
export function forgetDemoSession(): void {
  held = null;
  identityCache = null;
}

/** The held access token, for the daily refresh's sign-out of the identity's other sessions. */
export async function demoAccessToken(): Promise<string | null> {
  const identity = await demoIdentity();
  return identity ? accessToken(identity) : null;
}
