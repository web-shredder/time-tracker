import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createRateLimiter } from "../assistant/rate-limit";
import { admit, readRequestBody, type Deps, type Identity } from "./admit";

// Admission to /api/v2: routing, credentials as Harvest clients send them, URL tokens, the account
// id, scopes and rate limits.

const TOKEN = "tt_" + "a".repeat(43);
const HASH = createHash("sha256").update(TOKEN).digest("hex");

function identity(over: Partial<Identity> = {}): Identity {
  return {
    token_id: "t1",
    workspace_id: "w1",
    slug: "example",
    account_id: 100001,
    scopes: ["reports:read", "time:write"],
    member_id: "m1",
    user_id: "u1",
    role: "member",
    read_only: false,
    query_tokens: false,
    ...over,
  };
}

function deps(over: Partial<Identity> = {}, limits = { general: 100, reports: 100 }): Deps {
  return {
    identity: async (hash) => (hash === HASH ? identity(over) : null),
    limiters: { general: createRateLimiter(limits.general, 15_000), reports: createRateLimiter(limits.reports, 900_000) },
  };
}

const headers = (extra: Record<string, string> = {}) =>
  new Headers({ "User-Agent": "Example (admin@example.com)", Authorization: `Bearer ${TOKEN}`, "Harvest-Account-Id": "100001", ...extra });

const go = (method: string, path: string, h: Headers, d: Deps = deps()) => admit(method, new URL(`https://tracker.example.com${path}`), h, d);

describe("admit", () => {
  it("answers a request without Bearer credentials with Harvest's empty 404, and an empty Bearer with 401", async () => {
    for (const h of [headers({ Authorization: "" }), headers({ Authorization: "Basic abc" })]) {
      if (h.get("authorization") === "") h.delete("authorization");
      const r = await go("GET", "/api/v2/users/me", h);
      expect(r.ok ? 0 : r.reply.status).toBe(404);
      expect(r.ok ? null : r.reply.body).toBe("");
    }
    const empty = await go("GET", "/api/v2/users/me", headers({ Authorization: "Bearer" }));
    expect(empty.ok ? 0 : empty.reply.status).toBe(401);
  });

  it("routes PATCH and PUT on users/me to the token person's update", async () => {
    for (const m of ["PATCH", "PUT"]) {
      const r = await go(m, "/api/v2/users/me", headers(), deps({ scopes: ["reports:read", "people:write"] }));
      expect(r.ok && r.route.route.handler).toBe("updateMe");
    }
  });

  it("refuses with 429 when the count shared across instances is full, and falls back to this instance when it cannot be read", async () => {
    const full: Deps = { ...deps(), rateTake: async () => 9 };
    const r = await go("GET", "/api/v2/users/me", headers(), full);
    expect(r.ok ? 0 : r.reply.status).toBe(429);
    expect(r.ok ? "" : r.reply.headers["Retry-After"]).toBe("9");
    const down: Deps = { ...deps(), rateTake: async () => { throw new Error("down"); } };
    expect((await go("GET", "/api/v2/users/me", headers(), down)).ok).toBe(true);
    const seen: [string, boolean][] = [];
    const counting: Deps = { ...deps(), rateTake: async (key, report) => (seen.push([key, report]), 0) };
    await go("GET", "/api/v2/reports/time/clients?from=20260101&to=20260131", headers(), counting);
    expect(seen).toHaveLength(1);
    expect(seen[0][1]).toBe(true);
    expect(seen[0][0]).not.toContain(TOKEN);
  });

  it("accepts the Authorization header with the account id or the slug", async () => {
    expect((await go("GET", "/api/v2/users/me", headers())).ok).toBe(true);
    expect((await go("GET", "/api/v2/users/me", headers({ "Harvest-Account-Id": "example" }))).ok).toBe(true);
  });

  it("answers an unknown path and a wrong method with Harvest's HTML 404, and takes PUT as PATCH and a .json suffix", async () => {
    for (const [method, path] of [["GET", "/api/v2/nothing"], ["DELETE", "/api/v2/company"], ["POST", "/api/v2/users/me"]]) {
      const r = await go(method, path, headers());
      expect(r.ok ? 0 : r.reply.status, `${method} ${path}`).toBe(404);
      expect(r.ok ? "" : r.reply.headers["Content-Type"]).toContain("text/html");
    }
    const put = await go("PUT", "/api/v2/time_entries/5", headers());
    expect(put.ok && put.route.route.handler).toBe("updateTimeEntry");
    const json = await go("GET", "/api/v2/users/me.json", headers());
    expect(json.ok && json.route.route.handler).toBe("getMe");
  });

  it("requires a User-Agent, as Harvest does", async () => {
    const h = headers();
    h.delete("user-agent");
    const r = await go("GET", "/api/v2/users/me", h);
    expect(r.ok ? 0 : r.reply.status).toBe(400);
  });

  it("answers as Harvest does: an unknown token 401, another account id 404 in plain text, no account id 400", async () => {
    const bad = await go("GET", "/api/v2/users/me", headers({ Authorization: `Bearer tt_${"b".repeat(43)}` }));
    expect(bad.ok ? 0 : bad.reply.status).toBe(401);
    if (!bad.ok) expect(bad.reply.body).toEqual({ error: "invalid_token", error_description: "The access token provided is expired, revoked, malformed or invalid for other reasons." });
    const other = await go("GET", "/api/v2/users/me", headers({ "Harvest-Account-Id": "100002" }));
    expect(other.ok ? 0 : other.reply.status).toBe(404);
    if (!other.ok) expect(other.reply.body).toBe("No such account.");
    const none = await go("GET", "/api/v2/users/me", headers({ "Harvest-Account-Id": "" }));
    expect(none.ok ? 0 : none.reply.status).toBe(400);
    if (!none.ok) expect(none.reply.body).toEqual({ error: "bad_request", error_description: "Harvest-Account-Id header required" });
  });

  it("refuses a token in the URL by default, without echoing it", async () => {
    const h = new Headers({ "User-Agent": "Example" });
    const r = await go("GET", `/api/v2/users/me?access_token=${TOKEN}&account_id=100001`, h);
    expect(r.ok ? 0 : r.reply.status).toBe(401);
    expect(JSON.stringify(r.ok ? {} : r.reply.body)).not.toContain(TOKEN);
  });

  it("accepts a token in the URL for a GET when the workspace turned it on", async () => {
    const h = new Headers({ "User-Agent": "Example" });
    const r = await go("GET", `/api/v2/users/me?access_token=${TOKEN}&account_id=100001`, h, deps({ query_tokens: true }));
    expect(r.ok).toBe(true);
  });

  it("refuses a token in the URL for a write even when the setting is on", async () => {
    const h = new Headers({ "User-Agent": "Example" });
    for (const [method, path] of [["POST", "/api/v2/time_entries"], ["PATCH", "/api/v2/time_entries/5"], ["DELETE", "/api/v2/time_entries/5"]]) {
      const r = await go(method, `${path}?access_token=${TOKEN}&account_id=100001`, h, deps({ query_tokens: true }));
      expect(r.ok ? 0 : r.reply.status, method).toBe(401);
    }
  });

  it("refuses a route whose scope the token lacks, and writes in a workspace scheduled for deletion", async () => {
    const r = await go("POST", "/api/v2/clients", headers(), deps({ scopes: ["reports:read"] }));
    expect(r.ok ? 0 : r.reply.status).toBe(403);
    const w = await go("POST", "/api/v2/time_entries", headers(), deps({ read_only: true }));
    expect(w.ok ? 0 : w.reply.status).toBe(403);
    const read = await go("GET", "/api/v2/time_entries", headers(), deps({ read_only: true }));
    expect(read.ok).toBe(true);
  });

  it("limits requests per token and answers 429 with Retry-After", async () => {
    const d = deps({}, { general: 2, reports: 1 });
    expect((await go("GET", "/api/v2/users/me", headers(), d)).ok).toBe(true);
    expect((await go("GET", "/api/v2/reports/time/clients?from=2026-01-01&to=2026-01-31", headers(), d)).ok).toBe(true);
    const third = await go("GET", "/api/v2/users/me", headers(), d);
    expect(third.ok ? 0 : third.reply.status).toBe(429);
    expect(Number(third.ok ? 0 : third.reply.headers["Retry-After"])).toBeGreaterThan(0);
    // The report limit is separate and longer.
    const d2 = deps({}, { general: 100, reports: 1 });
    await go("GET", "/api/v2/reports/time/clients", headers(), d2);
    const r = await go("GET", "/api/v2/reports/time/team", headers(), d2);
    expect(r.ok ? 0 : r.reply.status).toBe(429);
    expect(Number(r.ok ? 0 : r.reply.headers["Retry-After"])).toBeGreaterThan(15);
    expect((await go("GET", "/api/v2/users/me", headers(), d2)).ok).toBe(true);
  });

  it("reads /users/me as its own route, not as a user id", async () => {
    const r = await go("GET", "/api/v2/users/me", headers());
    expect(r.ok && r.route.route.handler).toBe("getMe");
    const id = await go("GET", "/api/v2/users/42", headers());
    expect(id.ok && id.route.params.user_id).toBe("42");
  });
});

describe("request bodies", () => {
  const big = "x".repeat(300 * 1024);
  const streamOf = (text: string) =>
    new ReadableStream<Uint8Array>({
      start(c) {
        const bytes = new TextEncoder().encode(text);
        for (let i = 0; i < bytes.length; i += 16 * 1024) c.enqueue(bytes.slice(i, i + 16 * 1024));
        c.close();
      },
    });
  const post = (body: ReadableStream<Uint8Array> | string, headers: Record<string, string> = {}) =>
    new Request("https://tracker.example.com/api/v2/time_entries", { method: "POST", body, headers: { "content-type": "application/json", ...headers }, duplex: "half" } as RequestInit);

  it("refuses an oversized body sent without Content-Length with 413", async () => {
    const r = await readRequestBody(post(streamOf(`{"notes":"${big}"}`)), 256 * 1024);
    expect(r.ok ? 0 : r.reply.status).toBe(413);
  });

  it("refuses an oversized body with a false small Content-Length with 413", async () => {
    const r = await readRequestBody(post(streamOf(`{"notes":"${big}"}`), { "content-length": "10" }), 256 * 1024);
    expect(r.ok ? 0 : r.reply.status).toBe(413);
  });

  it("reads a normal JSON, form or multipart body", async () => {
    expect(await readRequestBody(post('{"hours":1.5}'), 256 * 1024)).toEqual({ ok: true, body: { hours: 1.5 } });
    const form = await readRequestBody(post("hours=1.5&external_reference[id]=9", { "content-type": "application/x-www-form-urlencoded" }), 256 * 1024);
    expect(form).toEqual({ ok: true, body: { hours: "1.5", external_reference: { id: "9" } } });
    const fd = new FormData();
    fd.set("notes", "Layout");
    const multipart = new Request("https://tracker.example.com/api/v2/time_entries", { method: "POST", body: fd });
    expect(await readRequestBody(multipart, 256 * 1024)).toEqual({ ok: true, body: { notes: "Layout" } });
  });
});
