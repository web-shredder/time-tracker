import { createHash } from "node:crypto";
import { accountMatches, QUERY_TOKEN_REFUSED, readCredentials } from "@/domain/harvest-api/auth";
import { apiError, UNAUTHORIZED, type ApiError } from "@/domain/harvest-api/errors";
import { bodyFromText, fromForm } from "@/domain/harvest-api/params";
import { matchRoute } from "@/domain/harvest-api/routes";
import type { Role } from "@/domain/harvest-api/serialize";
import { createRateLimiter, type RateLimiter } from "../assistant/rate-limit";

// Steps 1 to 5 of an /api/v2 request (dispatch.ts): the route, the credentials, the rate limits,
// the token and its scope. No I/O but deps.identity, so the tests run it with a fake.

export const GENERAL_LIMIT = { requests: 100, windowMs: 15_000 };
export const REPORT_LIMIT = { requests: 100, windowMs: 15 * 60_000 };

const general = createRateLimiter(GENERAL_LIMIT.requests, GENERAL_LIMIT.windowMs);
const reports = createRateLimiter(REPORT_LIMIT.requests, REPORT_LIMIT.windowMs);

export type Identity = {
  token_id: string;
  workspace_id: string;
  slug: string;
  account_id: number | string;
  scopes: string[];
  member_id: string;
  user_id: string;
  role: Role;
  read_only: boolean;
  query_tokens: boolean;
};

export type Deps = {
  identity(hash: string): Promise<Identity | null>;
  limiters?: { general: RateLimiter; reports: RateLimiter };
};

export type Reply = { status: number; body: unknown; headers: Record<string, string> };

export function reply(out: { status: number; body?: unknown; headers?: Record<string, string> } | ApiError): Reply {
  return { status: out.status, body: "body" in out ? (out.body ?? null) : null, headers: { ...(out.headers ?? {}) } };
}

/** Steps 1 to 5: the route, the credentials, the limits, the token and its scope. Exported for tests. */
export async function admit(
  method: string,
  url: URL,
  headers: Headers,
  deps: Deps,
): Promise<{ ok: false; reply: Reply } | { ok: true; route: NonNullable<ReturnType<typeof matchRoute>["match"]>; id: Identity }> {
  const path = url.pathname.replace(/^\/api/, "");
  const { match, allowed } = matchRoute(method, path);
  if (!match) {
    if (allowed.length) return { ok: false, reply: reply(apiError(405, `Use ${allowed.join(", ")} on this path.`, { Allow: allowed.join(", ") })) };
    return { ok: false, reply: reply(apiError(404, "Not found.")) };
  }
  const creds = readCredentials(headers, url.searchParams);
  if (!creds.ok) return { ok: false, reply: reply(creds.error) };
  // A token in the URL is never accepted for a write, whatever the workspace setting.
  if (creds.value.fromQuery && method !== "GET") return { ok: false, reply: reply(apiError(401, QUERY_TOKEN_REFUSED)) };
  const hash = createHash("sha256").update(creds.value.token, "utf8").digest("hex");
  const key = hash.slice(0, 24);
  const limiters = deps.limiters ?? { general, reports };
  for (const [limiter, on] of [[limiters.general, true], [limiters.reports, match.route.report === true]] as const) {
    if (!on) continue;
    if (!limiter.take(key)) {
      const wait = Math.max(1, limiter.retryAfter(key));
      return { ok: false, reply: reply(apiError(429, `Too many requests. Retry in ${wait} seconds.`, { "Retry-After": String(wait) })) };
    }
  }
  const id = await deps.identity(hash);
  if (!id || !accountMatches(creds.value.account, { accountId: Number(id.account_id), slug: id.slug })) {
    return { ok: false, reply: reply(apiError(401, UNAUTHORIZED)) };
  }
  if (creds.value.fromQuery && !id.query_tokens) return { ok: false, reply: reply(apiError(401, QUERY_TOKEN_REFUSED)) };
  if (!id.scopes.includes(match.route.scope)) {
    return { ok: false, reply: reply(apiError(403, `This token does not have the ${match.route.scope} scope. Create a token with it in Settings, API tokens.`)) };
  }
  if (method !== "GET" && id.read_only) {
    return { ok: false, reply: reply(apiError(403, "This workspace is scheduled for deletion and is read-only.")) };
  }
  return { ok: true, route: match, id };
}


/**
 * The request body, read as a stream and stopped as soon as it passes max bytes, whatever
 * Content-Length says (a chunked request sends none, and a client can send a false one).
 */
export async function readBounded(request: Request, max: number): Promise<{ ok: true; bytes: Uint8Array } | { ok: false }> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > max) return { ok: false };
  if (!request.body) return { ok: true, bytes: new Uint8Array(0) };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return { ok: false };
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return { ok: true, bytes: out };
}

/** The body as an object, parsed from bounded bytes: JSON, form-encoded or multipart form fields. */
export async function readRequestBody(request: Request, max: number): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; reply: Reply }> {
  if (request.method === "GET" || request.method === "DELETE") return { ok: true, body: {} };
  const read = await readBounded(request, max);
  if (!read.ok) return { ok: false, reply: reply(apiError(413, "The body is over 256 KB.")) };
  const type = request.headers.get("content-type") ?? "";
  if (type.toLowerCase().includes("multipart/form-data")) {
    try {
      const form = await new Response(read.bytes as BodyInit, { headers: { "content-type": type } }).formData();
      const entries: [string, string][] = [];
      form.forEach((v, k) => {
        if (typeof v === "string") entries.push([k, v]);
      });
      return { ok: true, body: fromForm(entries) };
    } catch {
      return { ok: false, reply: reply(apiError(400, "The form body could not be read.")) };
    }
  }
  const parsed = bodyFromText(new TextDecoder().decode(read.bytes), type);
  if (!parsed.ok) return { ok: false, reply: reply(apiError(400, parsed.error)) };
  return { ok: true, body: parsed.value };
}
