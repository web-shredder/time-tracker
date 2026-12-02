import { appOrigin } from "@/brand/legal";
import { EXAMPLE_BASE } from "../help/api/_content";
import { llmsFullTxt } from "../help/api/markdown";

// /llms-full.txt: the API reference and the help guides as one Markdown document.

export function GET() {
  return new Response(llmsFullTxt(appOrigin() ?? EXAMPLE_BASE), {
    headers: { "Content-Type": "text/markdown; charset=utf-8", "Cache-Control": "public, max-age=300" },
  });
}
