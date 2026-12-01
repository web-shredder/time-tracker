import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkCallback, pkcePair, signState, STATE_TTL_SECONDS, verifyState } from "./state";

const key = randomBytes(32);
const now = 1_800_000_000;
const payload = { m: "member-1", w: "e2e", n: "nonce-1", exp: now + STATE_TTL_SECONDS };

describe("OAuth state", () => {
  it("accepts the state for the signed-in member with the matching cookie nonce", () => {
    const state = signState(payload, key);
    expect(verifyState(state, key, { memberIds: ["member-1"], cookieNonce: "nonce-1", now })).toEqual({ ok: true, payload });
  });

  it("refuses a state made for another member", () => {
    const state = signState(payload, key);
    expect(verifyState(state, key, { memberIds: ["member-2"], cookieNonce: "nonce-1", now })).toEqual({ ok: false, reason: "member" });
  });

  it("refuses an expired state", () => {
    const state = signState(payload, key);
    expect(verifyState(state, key, { memberIds: ["member-1"], cookieNonce: "nonce-1", now: payload.exp + 1 })).toEqual({ ok: false, reason: "expired" });
  });

  it("refuses a replayed state: the cookie that held its nonce is gone or holds another", () => {
    const state = signState(payload, key);
    expect(verifyState(state, key, { memberIds: ["member-1"], cookieNonce: null, now })).toEqual({ ok: false, reason: "replayed" });
    expect(verifyState(state, key, { memberIds: ["member-1"], cookieNonce: "nonce-2", now })).toEqual({ ok: false, reason: "replayed" });
  });

  it("refuses a state with a changed payload or signature, or another key", () => {
    const state = signState(payload, key);
    const [body, sig] = state.split(".");
    const forged = Buffer.from(JSON.stringify({ ...payload, m: "member-2" })).toString("base64url");
    expect(verifyState(`${forged}.${sig}`, key, { memberIds: ["member-2"], cookieNonce: "nonce-1", now }).ok).toBe(false);
    expect(verifyState(`${body}.${sig.slice(0, -2)}AA`, key, { memberIds: ["member-1"], cookieNonce: "nonce-1", now }).ok).toBe(false);
    expect(verifyState(state, randomBytes(32), { memberIds: ["member-1"], cookieNonce: "nonce-1", now }).ok).toBe(false);
    expect(verifyState("", key, { memberIds: ["member-1"], cookieNonce: "nonce-1", now }).ok).toBe(false);
    expect(verifyState("a.b.c", key, { memberIds: ["member-1"], cookieNonce: "nonce-1", now }).ok).toBe(false);
  });

  it("refuses a workspace slug that is not a slug", () => {
    const state = signState({ ...payload, w: "../evil" }, key);
    expect(verifyState(state, key, { memberIds: ["member-1"], cookieNonce: "nonce-1", now }).ok).toBe(false);
  });
});

describe("pkcePair", () => {
  it("makes an S256 challenge from a 43 to 128 character verifier", () => {
    const { verifier, challenge } = pkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9\-._~]{43,128}$/);
    expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
  });
});

describe("checkCallback", () => {
  const mine = [{ memberId: "member-1", slug: "e2e" }, { memberId: "member-9", slug: "other" }];
  const cookie = () => ({ n: "nonce-1", v: "verifier-1" });

  it("returns the membership and the PKCE verifier for the person who started the flow", () => {
    const r = checkCallback(signState(payload, key), key, mine, cookie, now);
    expect(r).toMatchObject({ ok: true, membership: mine[0], verifier: "verifier-1" });
  });

  it("refuses a state made for someone else's membership, so a Google account cannot be attached to another member", () => {
    const theirs = signState({ ...payload, m: "member-2" }, key);
    expect(checkCallback(theirs, key, mine, cookie, now)).toMatchObject({ ok: false, reason: "member" });
    // The person's own member id with another workspace's slug does not match either.
    expect(checkCallback(signState({ ...payload, w: "other" }, key), key, mine, cookie, now)).toMatchObject({ ok: false, reason: "member" });
  });

  it("refuses an expired state", () => {
    expect(checkCallback(signState(payload, key), key, mine, cookie, payload.exp + 1)).toMatchObject({ ok: false, reason: "expired" });
  });

  it("refuses a replayed state, once the cookie is gone", () => {
    expect(checkCallback(signState(payload, key), key, mine, () => null, now)).toMatchObject({ ok: false, reason: "replayed" });
  });

  it("opens the cookie with the state's member id", () => {
    const seen: string[] = [];
    checkCallback(signState(payload, key), key, mine, (id) => (seen.push(id), cookie()), now);
    expect(seen).toEqual(["member-1"]);
  });

  it("refuses a state this server did not sign", () => {
    expect(checkCallback(signState(payload, randomBytes(32)), key, mine, cookie, now)).toMatchObject({ ok: false, reason: "signature" });
  });
});
