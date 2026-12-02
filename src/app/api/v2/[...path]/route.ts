import { serveHarvest } from "@/server/harvest-api/dispatch";

// The Harvest-compatible API (docs/api/README.md): Harvest API v2's paths, methods, parameters
// and objects under /api/v2. Authenticated by a workspace API token and the account id, not by a
// signed-in session; the access rule is in src/server/harvest-api/dispatch.ts.

export const maxDuration = 60;

const JSON_TYPE = "application/json; charset=utf-8";

async function handle(request: Request): Promise<Response> {
  const requestId = crypto.randomUUID();
  try {
    const r = await serveHarvest(request);
    // X-Request-Id names the request in the server log, as Harvest's (Rails) responses do.
    const headers: Record<string, string> = { "Cache-Control": "no-store", "X-Request-Id": requestId, ...r.headers };
    if (r.body === null || r.body === undefined) return new Response(null, { status: r.status, headers });
    // A string body (Harvest's HTML 404 and 400 pages, its plain-text "No such account.") goes out
    // as is with the content type its reply names; everything else is JSON, typed as Harvest types it.
    if (typeof r.body === "string") return new Response(r.body, { status: r.status, headers });
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": JSON_TYPE, ...headers } });
  } catch (error) {
    console.error("Harvest API failed", requestId, error instanceof Error ? error.message : "unknown");
    return new Response(JSON.stringify({ status: 500, error: "Internal Server Error", message: "The request could not be handled. Try again." }), {
      status: 500,
      headers: { "Cache-Control": "no-store", "Content-Type": JSON_TYPE, "X-Request-Id": requestId },
    });
  }
}

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const DELETE = handle;
export const PUT = handle;
