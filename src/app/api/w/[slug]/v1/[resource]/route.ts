import { isDemoRequest } from "@/lib/demo/request";
import { serveRead } from "@/server/api/service";

// Read API for scripts and agents (docs/setup/API.md): time-entries, hours, retainers, clients,
// projects and people. Authenticated by a workspace API token with the reports:read scope, not
// by a signed-in session; the access rule is in src/server/api/read.ts.

export const maxDuration = 60;

export async function GET(request: Request, ctx: { params: Promise<{ slug: string; resource: string }> }) {
  const { slug, resource } = await ctx.params;
  // The public demo has no API: no token can exist for it (migration 0057), and its visitors get none.
  if (await isDemoRequest()) return Response.json({ error: "The demo has no API." }, { status: 403, headers: { "Cache-Control": "no-store" } });
  try {
    const result = await serveRead(slug, resource, request.headers.get("authorization"), new URL(request.url).searchParams);
    return Response.json(result.body, { status: result.status, headers: { "Cache-Control": "no-store", ...result.headers } });
  } catch (error) {
    console.error("Read API failed", error instanceof Error ? error.message : "unknown");
    return Response.json({ error: "The request could not be handled. Try again." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}

const notAllowed = () => Response.json({ error: "The read API takes GET only. See docs/setup/API.md." }, { status: 405, headers: { Allow: "GET" } });
export const POST = notAllowed;
export const PUT = notAllowed;
export const PATCH = notAllowed;
export const DELETE = notAllowed;
