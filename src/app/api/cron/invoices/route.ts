import { createHash, timingSafeEqual } from "node:crypto";
import { createServiceSupabase } from "@/lib/supabase/service";
import { pdfFor } from "@/server/documents/load";
import { NO_ORIGIN_ERROR, trustedOrigin } from "@/server/email/origin";
import { runInvoiceJob } from "@/server/invoicing/recurring";

// The daily invoices job, called by Vercel Cron (vercel.json, "15 12 * * *") with
// "Authorization: Bearer <CRON_SECRET>": recurring invoices that are due, reminders N days after a
// due date and thank-you notes, each only in workspaces with the Invoices module on. Recurring
// invoices are drafts unless a schedule's automatic sending is on. Any request without the exact
// header is refused, and every request is refused when CRON_SECRET is not set.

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
    const lines = await runInvoiceJob(createServiceSupabase(), { origin, renderPdf: pdfFor });
    const failed = lines.filter((l) => !l.ok).length;
    for (const l of lines) console.log(`Invoices job: ${l.what} ${l.ok ? "done" : `failed: ${l.error}`}`);
    return Response.json({ ok: failed === 0, runs: lines.length, failed }, { status: 200 });
  } catch (error) {
    console.error("Invoices job failed", error instanceof Error ? error.message : error);
    return Response.json({ ok: false, error: "The invoices job could not start." }, { status: 500 });
  }
}
