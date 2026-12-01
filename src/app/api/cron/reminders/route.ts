import { createHash, timingSafeEqual } from "node:crypto";
import { createServiceSupabase } from "@/lib/supabase/service";
import { NO_ORIGIN_ERROR, trustedOrigin } from "@/server/email/origin";
import { runReminderJob, summarizeReminders, supabaseReminderStore } from "@/server/reminders/job";

// The timesheet reminder job, called every hour by Vercel Cron (vercel.json, "5 * * * *") with
// "Authorization: Bearer <CRON_SECRET>". Each workspace's reminder goes out at the first run on
// its chosen local day at or after its chosen local hour (src/domain/reminders.ts). Any request
// without that exact header is refused, and every request is refused when CRON_SECRET is not set.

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
  const own = new URL(request.url);
  const origin = trustedOrigin(process.env, { host: own.host, proto: own.protocol.replace(":", "") });
  if (!origin) return Response.json({ ok: false, error: NO_ORIGIN_ERROR }, { status: 500 });
  try {
    const runs = await runReminderJob({ store: supabaseReminderStore(createServiceSupabase()), origin });
    const lines = summarizeReminders(runs);
    for (const line of lines) console.log(`Reminders job: ${line}`);
    const failed = runs.filter((r) => r.error).length;
    return Response.json({ ok: failed === 0, workspaces: runs.length, failed, lines }, { status: failed ? 500 : 200 });
  } catch (error) {
    console.error("Reminders job failed", error instanceof Error ? error.message : error);
    return Response.json({ ok: false, error: "The reminders job could not start." }, { status: 500 });
  }
}
