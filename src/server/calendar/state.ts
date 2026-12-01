import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// The OAuth `state` for connecting Google Calendar: the member id and workspace slug it was made
// for, a nonce, and an expiry, signed with HMAC-SHA256. The nonce is also kept in a short-lived
// httpOnly cookie with the PKCE verifier; the callback deletes that cookie, so a state can be used
// once, only in the browser that started the flow, and only by the member it was made for.

export const STATE_TTL_SECONDS = 600;

export type StatePayload = {
  /** members.id of the person who started the flow. */
  m: string;
  /** Workspace slug, for the redirect back. */
  w: string;
  /** Nonce, matched against the cookie. */
  n: string;
  /** Expiry, Unix seconds. */
  exp: number;
  /** 1 when the flow also asks to read the person's list of calendars. */
  c?: 1;
};

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62})$/;

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** A PKCE verifier (43 characters) and its S256 challenge. */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomToken(32);
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

function mac(body: string, key: Buffer): Buffer {
  return createHmac("sha256", key).update(body).digest();
}

export function signState(payload: StatePayload, key: Buffer): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${mac(body, key).toString("base64url")}`;
}

export type StateFailure = "malformed" | "signature" | "expired" | "member" | "replayed";

export type StateCheck = { ok: true; payload: StatePayload } | { ok: false; reason: StateFailure };

/** The payload of a state this server signed, without the expiry, member and nonce checks; or null. */
export function readSignedState(state: string | null, key: Buffer): StatePayload | null {
  if (typeof state !== "string" || state.length > 2048) return null;
  const parts = state.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [body, sig] = parts;
  const given = Buffer.from(sig, "base64url");
  const wanted = mac(body, key);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return null;
  let payload: StatePayload;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (
    !payload ||
    typeof payload.m !== "string" ||
    typeof payload.w !== "string" ||
    !SLUG.test(payload.w) ||
    typeof payload.n !== "string" ||
    typeof payload.exp !== "number"
  ) {
    return null;
  }
  return payload;
}

export function verifyState(
  state: string | null,
  key: Buffer,
  expect: { memberIds: string[]; cookieNonce: string | null; now?: number },
): StateCheck {
  const payload = readSignedState(state, key);
  if (!payload) return { ok: false, reason: "malformed" };
  const now = expect.now ?? Math.floor(Date.now() / 1000);
  if (payload.exp < now) return { ok: false, reason: "expired" };
  if (!expect.memberIds.includes(payload.m)) return { ok: false, reason: "member" };
  if (!expect.cookieNonce || expect.cookieNonce !== payload.n) return { ok: false, reason: "replayed" };
  return { ok: true, payload };
}

export type CallbackCheck<M> =
  | { ok: true; payload: StatePayload; membership: M; verifier: string }
  | { ok: false; reason: StateFailure; membership: M | null };

/**
 * The callback's decision. The state must be signed here, unexpired, made for one of the signed-in
 * person's own memberships (by member id and slug), and carry the nonce from this browser's
 * cookie, which `cookieFor` opens with that member id.
 */
export function checkCallback<M extends { memberId: string; slug: string }>(
  state: string | null,
  key: Buffer,
  memberships: M[],
  cookieFor: (memberId: string) => { n: string; v: string } | null,
  now?: number,
): CallbackCheck<M> {
  const payload = readSignedState(state, key);
  if (!payload) return { ok: false, reason: "signature", membership: null };
  const membership = memberships.find((m) => m.memberId === payload.m && m.slug === payload.w) ?? null;
  if (!membership) return { ok: false, reason: "member", membership: null };
  const cookie = cookieFor(membership.memberId);
  const check = verifyState(state, key, { memberIds: [membership.memberId], cookieNonce: cookie?.n ?? null, now });
  if (!check.ok) return { ok: false, reason: check.reason, membership };
  return { ok: true, payload: check.payload, membership, verifier: cookie!.v };
}
