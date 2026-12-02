import { createHash, timingSafeEqual } from "node:crypto";
import { refreshDemo } from "@/server/demo/refresh";

// The daily refresh of the public demo (docs/setup/DEMO.md), called by Vercel Cron (vercel.json)
// with "Authorization: Bearer <CRON_SECRET>", like the other jobs. It reseeds the demo workspace so
// its dates end today. The route refuses every request when CRON_SECRET is not set.

export const maxDuration = 300;

function sameSecret(header: string | null, secret: string): boolean {
  if (!header) return false;
  const a = createHash("sha256").update(header).digest();
  const b = createHash("sha256").update(`Bearer ${secret}`).digest();
  return timingSafeEqual(a, b);
}

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || !sameSecret(request.headers.get("authorization"), secret)) {
    return new Response("Unauthorized", { status: 401 });
  }
  try {
    const r = await refreshDemo();
    if (!r.refreshed) return Response.json({ ok: true, refreshed: false });
    console.log(`Demo job: ${r.entries} entries through ${r.today}.`);
    return Response.json({ ok: true, refreshed: true, today: r.today, entries: r.entries });
  } catch (error) {
    console.error("Demo job failed", error instanceof Error ? error.message : error);
    return Response.json({ ok: false }, { status: 500 });
  }
}
