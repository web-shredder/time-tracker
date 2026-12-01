import { createHash, timingSafeEqual } from "node:crypto";
import { connectedWorkspaces } from "@/server/asana/store";
import { refreshAsanaProjects } from "@/server/asana/sync";

// The daily Asana read, called by Vercel Cron (vercel.json) with "Authorization: Bearer
// <CRON_SECRET>", like the notices job. For each workspace with an Asana connection it reads the
// linked Asana projects whose cache is older than a few minutes, one project at a time. The route
// refuses every request when CRON_SECRET is not set. Logs name no workspace, project or task.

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
  let read = 0;
  let failed = 0;
  for (const ws of await connectedWorkspaces()) {
    const r = await refreshAsanaProjects(ws, "all").catch(() => ({ ok: false as const, error: "failed" }));
    if (r.ok) read += r.read;
    else failed++;
  }
  console.log(`Asana job: ${read} projects read, ${failed} workspaces failed.`);
  return Response.json({ ok: failed === 0, read, failed }, { status: failed ? 500 : 200 });
}
