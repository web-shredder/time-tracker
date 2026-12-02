import { appOrigin } from "@/brand/legal";
import { EXAMPLE_BASE } from "../../../help/api/_content";
import { markdownFor, markdownPaths } from "../../../help/api/markdown";

// The docs as Markdown. Readers reach it at a page's address plus .md, or at the page's own address
// with Accept: text/markdown; src/proxy.ts rewrites both to this path (markdownRewrite in
// src/app/help/markdown-path.ts).

export function generateStaticParams() {
  return markdownPaths().map((path) => ({ path }));
}

export async function GET(_request: Request, { params }: { params: Promise<{ path?: string[] }> }) {
  const { path = [] } = await params;
  const base = appOrigin() ?? EXAMPLE_BASE;
  const md = markdownFor(path, base);
  if (md === null) return new Response("Not found\n", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const html = path.length === 0 ? "/docs" : `/docs/${path.join("/")}`;
  return new Response(md, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      Vary: "Accept",
      Link: `<${base}${html}>; rel="canonical"`,
      "Cache-Control": "public, max-age=300",
    },
  });
}
