import { createHash, timingSafeEqual } from "node:crypto";
import { createServiceSupabase } from "@/lib/supabase/service";
import { NO_ORIGIN_ERROR, trustedOrigin } from "@/server/email/origin";
import { runNoticesJob, summarize } from "@/server/notices/job";

// The daily notices job, called by Vercel Cron (vercel.json) with a GET request that carries
// "Authorization: Bearer <CRON_SECRET>". Any request without that exact header is refused, and
// the route refuses every request when CRON_SECRET is not set. See docs/runbook.md, "Notices job".

/** Every workspace in one invocation. */
export const maxDuration = 300;

function sameSecret(header: string | null, secret: string): boolean {
  if (!header) return false;
  // Compare digests so the comparison takes the same time for any header length.
  const a = createHash("sha256").update(header).digest();
  const b = createHash("sha256").update(`Bearer ${secret}`).digest();
  return timingSafeEqual(a, b);
}

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || !sameSecret(request.headers.get("authorization"), secret)) {
    return new Response("Unauthorized", { status: 401 });
  }

  // Links in emails use only a configured origin; the request's host only outside production.
  const own = new URL(request.url);
  const baseUrl = trustedOrigin(process.env, { host: own.host, proto: own.protocol.replace(":", "") });
  if (!baseUrl) return Response.json({ ok: false, error: NO_ORIGIN_ERROR }, { status: 500 });

  try {
    const runs = await runNoticesJob({ db: createServiceSupabase(), baseUrl });
    const lines = summarize(runs);
    for (const line of lines) console.log(`Notices job: ${line}`);
    const failed = runs.filter((r) => !r.ok).length;
    return Response.json({ ok: failed === 0, workspaces: runs.length, failed, lines }, { status: failed ? 500 : 200 });
  } catch (error) {
    console.error("Notices job failed", error instanceof Error ? error.message : error);
    return Response.json({ ok: false, error: "The notices job could not start." }, { status: 500 });
  }
}
