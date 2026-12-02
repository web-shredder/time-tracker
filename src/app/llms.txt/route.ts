import { appOrigin } from "@/brand/legal";
import { EXAMPLE_BASE } from "../help/api/_content";
import { llmsTxt } from "../help/api/markdown";

// /llms.txt: the docs index for AI agents (llmstxt.org), each link to a page's Markdown.

export function GET() {
  return new Response(llmsTxt(appOrigin() ?? EXAMPLE_BASE), {
    headers: { "Content-Type": "text/markdown; charset=utf-8", "Cache-Control": "public, max-age=300" },
  });
}
