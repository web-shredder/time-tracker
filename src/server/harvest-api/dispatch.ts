import "server-only";
import { appOrigin } from "@/brand/legal";
import { runAsApiCaller } from "@/lib/api-caller/store";
import { createServiceSupabase } from "@/lib/supabase/service";
import { apiError, UNAUTHORIZED } from "@/domain/harvest-api/errors";
import { BODY_MAX_BYTES } from "@/domain/harvest-api/params";
import { admit, readRequestBody, reply, type Deps, type Identity, type Reply } from "./admit";
import type { Ctx } from "./context";
import { HANDLERS } from "./handlers";
import { accessTokenFor, clientFor, forgetSession } from "./session";

// The /api/v2 request flow (docs/api/README.md):
//   1. The route table (src/domain/harvest-api/routes.ts) names the endpoint; an unknown path is a
//      404 and a known path with another method a 405.
//   2. The client's credentials are read as Harvest reads them (User-Agent, Bearer token,
//      Harvest-Account-Id or account_id). A token in the access_token query parameter is refused
//      unless the workspace turned on api_query_tokens, and always for writes. The query string is
//      never logged here, and the rate limits are keyed on part of the token's SHA-256 hash.
//   3. Rate limits, per token: Harvest's 100 requests in 15 seconds, and 100 in 15 minutes for the
//      reports endpoints. Counted across server instances in Postgres (public.api_rate_take,
//      migration 0059), in the same round trip as step 4, and in memory on each instance as a
//      fallback. Over the limit: 429 with Retry-After in seconds.
//   4. public.api_token_identity (service role) returns the token's workspace, scopes and person;
//      an unknown or revoked token, or an account id of another workspace, is the same 401.
//   5. The route's scope must be on the token.
//   6. The handler runs inside runAsApiCaller with a Supabase session of the token's person
//      (session.ts), so the database applies that person's row-level security to every read and
//      write and the app's own server functions run unchanged. The service role is used only for
//      steps 4 and 6 and the audit row.

const serviceDeps: Deps = {
  async identity(hash) {
    const { data, error } = await createServiceSupabase().rpc("api_token_identity", { p_hash: hash });
    if (error) throw new Error("api_token_identity failed");
    return ((Array.isArray(data) ? data[0] : null) as Identity | null) ?? null;
  },
  async rateTake(key, report) {
    const { data, error } = await createServiceSupabase().rpc("api_rate_take", { p_key: key, p_report: report });
    return error || typeof data !== "number" ? null : data;
  },
};

export async function serveHarvest(request: Request, deps: Deps = serviceDeps): Promise<Reply> {
  const url = new URL(request.url);
  const admitted = await admit(request.method, url, request.headers, deps);
  if (!admitted.ok) return admitted.reply;
  const { route, id } = admitted;
  const body = await readRequestBody(request, BODY_MAX_BYTES);
  if (!body.ok) return body.reply;

  const access = await accessTokenFor(id.token_id, id.user_id);
  const db = clientFor(access);
  const { data: company, error } = await db.rpc("hv_company", { p_ws: id.workspace_id });
  const ws = (Array.isArray(company) ? company[0] : null) as { name: string; timezone: string } | null;
  if (error || !ws) {
    forgetSession(id.token_id);
    return reply(apiError(401, UNAUTHORIZED));
  }
  const origin = appOrigin() ?? url.origin;
  const service = createServiceSupabase();
  const ctx: Ctx = {
    db,
    ws: id.workspace_id,
    slug: id.slug,
    accountId: Number(id.account_id),
    tokenId: id.token_id,
    memberId: id.member_id,
    role: id.role,
    scopes: id.scopes,
    grants: { role: id.role, memberId: id.member_id, rates: id.scopes.includes("rates:read"), people: id.scopes.includes("people:read") },
    timezone: ws.timezone,
    readOnly: id.read_only,
    url,
    query: url.searchParams,
    params: route.params,
    body: body.body,
    origin,
    route: route.route,
    async audit(entity, entityId, detail = {}) {
      const { error: auditError } = await service.from("audit_log").insert({
        workspace_id: id.workspace_id,
        actor_member_id: id.member_id,
        action: "api_write",
        entity,
        entity_id: entityId,
        detail: { token_id: id.token_id, method: request.method, path: url.pathname.slice(0, 200), ...detail },
      });
      if (auditError) console.error("The API write was not audited", auditError.message);
    },
  };
  const session = {
    userId: id.user_id,
    email: "",
    accountDeletionDueAt: null,
    memberships: [{ workspaceId: id.workspace_id, slug: id.slug, name: ws.name, memberId: id.member_id, role: id.role, logoUrl: null, avatarUrl: null }],
  };
  const handler = HANDLERS[route.route.handler];
  const out = await runAsApiCaller({ session, supabase: db }, () => handler(ctx));
  return reply(out);
}
