import { isDemoRequest } from "@/lib/demo/request";
import { postUsage } from "@/server/usage/api";

// AI usage entries for agents and scripts (docs/setup/API.md). Authenticated by a workspace API
// token with the usage:write scope, not by a signed-in session.

export const maxDuration = 60;

const MAX_BYTES = 2_000_000;

export async function POST(request: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  if (await isDemoRequest()) return Response.json({ error: "The demo has no API." }, { status: 403 });
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_BYTES) return Response.json({ error: "The body is over 2 MB. Send at most 500 entries per request." }, { status: 413 });
  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BYTES) return Response.json({ error: "The body is over 2 MB. Send at most 500 entries per request." }, { status: 413 });
    body = JSON.parse(text);
  } catch {
    return Response.json({ error: "The body is not JSON." }, { status: 400 });
  }
  try {
    const result = await postUsage(slug, request.headers.get("authorization"), body);
    return Response.json(result.body, { status: result.status, headers: result.headers });
  } catch (error) {
    console.error("Usage API failed", error instanceof Error ? error.message : "unknown");
    return Response.json({ error: "The request could not be handled. Try again." }, { status: 500 });
  }
}

export function GET() {
  return Response.json({ error: "Use POST. See docs/setup/API.md." }, { status: 405 });
}
