import { serveHarvest } from "@/server/harvest-api/dispatch";

// The Harvest-compatible API (docs/api/README.md): Harvest API v2's paths, methods, parameters
// and objects under /api/v2. Authenticated by a workspace API token and the account id, not by a
// signed-in session; the access rule is in src/server/harvest-api/dispatch.ts.

export const maxDuration = 60;

async function handle(request: Request): Promise<Response> {
  try {
    const r = await serveHarvest(request);
    const headers = { "Cache-Control": "no-store", ...r.headers };
    if (r.body === null || r.body === undefined) return new Response(null, { status: r.status, headers });
    return Response.json(r.body, { status: r.status, headers });
  } catch (error) {
    console.error("Harvest API failed", error instanceof Error ? error.message : "unknown");
    return Response.json({ status: 500, error: "Internal Server Error", message: "The request could not be handled. Try again." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const DELETE = handle;
export const PUT = handle;
