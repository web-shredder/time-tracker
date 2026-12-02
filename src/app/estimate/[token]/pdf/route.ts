import { allowPublicRequest, pdfFor, publicDocument } from "@/server/documents/load";
import { pdfFileName } from "@/server/documents/payload";

// The PDF of a sent estimate for whoever holds its link. Not counted as a view.
export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!(await allowPublicRequest())) return new Response("Too many requests", { status: 429, headers: { "Retry-After": "60" } });
  const d = await publicDocument("estimate", token, false);
  if (!d) return new Response("Not found", { status: 404, headers: { "X-Robots-Tag": "noindex" } });
  const bytes = await pdfFor(d);
  return new Response(Buffer.from(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${pdfFileName(d)}"`,
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "Referrer-Policy": "no-referrer",
    },
  });
}
