import { createHash, timingSafeEqual } from "node:crypto";
import { deletionDeps } from "@/server/deletion/deps";
import { runDueDeletions } from "@/server/deletion/run";

// The daily deletion job, called by Vercel Cron (vercel.json) with a GET request that carries
// "Authorization: Bearer <CRON_SECRET>", like the notices job. It carries out every workspace and
// account deletion whose grace period of 7 days is over (migration 0040, docs/setup/DELETION.md).
// The route refuses every request when CRON_SECRET is not set.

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
    const runs = await runDueDeletions(deletionDeps());
    const failed = runs.filter((r) => !r.ok);
    // Errors name database functions only, never a workspace or a person.
    for (const r of failed) console.error(`Deletion job: a ${r.kind} deletion failed: ${r.error}`);
    console.log(`Deletion job: ${runs.length - failed.length} carried out, ${failed.length} failed.`);
    return Response.json({ ok: failed.length === 0, done: runs.length - failed.length, failed: failed.length }, { status: failed.length ? 500 : 200 });
  } catch (error) {
    console.error("Deletion job failed", error instanceof Error ? error.message : error);
    return Response.json({ ok: false, error: "The deletion job could not start." }, { status: 500 });
  }
}
