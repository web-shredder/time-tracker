import { isDemoRequest } from "@/lib/demo/request";
import { getSession } from "@/lib/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { exportFiles, type ExportDb } from "@/server/export/workspace";
import { zipStream } from "@/server/export/zip";
import { readModules } from "@/server/invoicing/context";

// "Download all data" (Settings): a ZIP of CSV files, one per business table of the workspace.
// Owners and admins. Every read uses the caller's own session, so row-level security decides what
// is included (cost rates reach an owner only). The archive is written while it is read, a page of
// rows at a time.

export const maxDuration = 300;

export async function GET(_request: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  // A whole-workspace archive is heavy; the public demo does not offer it.
  if (await isDemoRequest()) return new Response("The demo does not offer downloads.", { status: 403 });
  const session = await getSession();
  const m = session?.memberships.find((x) => x.slug === slug);
  if (!session || session.accountDeletionDueAt || !m || (m.role !== "owner" && m.role !== "admin")) {
    return new Response("Not found", { status: 404 });
  }
  const db = await createServerSupabase();
  const modules = await readModules(db, m.workspaceId);
  const files = exportFiles({ db: db as unknown as ExportDb, workspaceId: m.workspaceId, workspaceName: m.name, owner: m.role === "owner", modules });
  const bytes = zipStream(files);
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await bytes.next();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (e) {
        console.error("Export failed", e instanceof Error ? e.message : e);
        controller.error(e);
      }
    },
    async cancel() {
      await bytes.return(undefined);
    },
  });
  const day = new Date().toISOString().slice(0, 10);
  return new Response(body, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${slug}-data-${day}.zip"`,
      "Cache-Control": "no-store",
    },
  });
}
