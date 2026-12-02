import { requireMember } from "@/lib/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { documentPayload, pdfFor } from "@/server/documents/load";
import { pdfFileName } from "@/server/documents/payload";
import { readModules } from "@/server/invoicing/context";

// The PDF of an invoice or estimate for a signed-in person who can read it: the person's own
// client must return the row (row-level security: owners and admins, and a managing manager when
// the workspace allows), and the module must be on. Then the document is drawn with the secret key.

export async function GET(_req: Request, { params }: { params: Promise<{ slug: string; kind: string; id: string }> }) {
  const { slug, kind, id } = await params;
  if (kind !== "invoice" && kind !== "estimate") return new Response("Not found", { status: 404 });
  const m = await requireMember(slug);
  const db = await createServerSupabase();
  const modules = await readModules(db, m.workspaceId);
  if (!modules[kind === "invoice" ? "invoices" : "estimates"]) return new Response("Not found", { status: 404 });
  const { data } = await db.from(kind === "invoice" ? "invoices" : "estimates").select("id").eq("id", id).eq("workspace_id", m.workspaceId).maybeSingle();
  if (!data) return new Response("Not found", { status: 404 });
  const d = await documentPayload(kind, id);
  if (!d) return new Response("Not found", { status: 404 });
  const bytes = await pdfFor(d);
  return new Response(Buffer.from(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${pdfFileName(d)}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
