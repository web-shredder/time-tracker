// Which docs addresses answer with Markdown, for src/proxy.ts. Kept free of the content modules so
// the proxy stays small: an unknown page is answered 404 by the Markdown route
// (src/app/docs/md/[[...path]]/route.ts). The old /help addresses redirect to /docs first
// (next.config.ts), so they reach this with their /docs address.

const MD_ROOT = "/docs/md";
const SLUG = "[a-z0-9-]+";

/** The Markdown route for a path ending in .md, such as /docs/api/time-entries.md. */
function fromMdPath(pathname: string): string | null {
  if (pathname === "/docs.md" || pathname === "/docs/index.md") return MD_ROOT;
  if (pathname === "/docs/api.md" || pathname === "/docs/api/index.md") return `${MD_ROOT}/api`;
  const api = new RegExp(`^/docs/api/(${SLUG})\\.md$`).exec(pathname);
  if (api) return `${MD_ROOT}/api/${api[1]}`;
  const page = new RegExp(`^/docs/(${SLUG})\\.md$`).exec(pathname);
  if (page) return `${MD_ROOT}/${page[1]}`;
  return null;
}

/** The Markdown route for an HTML docs address, such as /docs/api/time-entries. */
function fromPagePath(pathname: string): string | null {
  const p = pathname.replace(/\/$/, "");
  if (p === "/docs") return MD_ROOT;
  if (p === "/docs/api") return `${MD_ROOT}/api`;
  const api = new RegExp(`^/docs/api/(${SLUG})$`).exec(p);
  if (api) return `${MD_ROOT}/api/${api[1]}`;
  const page = new RegExp(`^/docs/(${SLUG})$`).exec(p);
  if (page && page[1] !== "md") return `${MD_ROOT}/${page[1]}`;
  return null;
}

/** The quality factor the Accept header gives a media type, 0 when it does not list it. */
function quality(accept: string, type: string): number {
  let q = 0;
  for (const part of accept.split(",")) {
    const [media, ...params] = part.trim().toLowerCase().split(";");
    if (media.trim() !== type) continue;
    const qp = params.map((x) => x.trim()).find((x) => x.startsWith("q="));
    q = Math.max(q, qp ? Number(qp.slice(2)) || 0 : 1);
  }
  return q;
}

/** True when the Accept header ranks text/markdown at or above text/html. */
export function prefersMarkdown(accept: string | null): boolean {
  if (!accept) return false;
  const md = quality(accept, "text/markdown");
  return md > 0 && md >= quality(accept, "text/html");
}

/** True for the docs and their Markdown, so the proxy can add Vary: Accept. */
export function isDocsPath(pathname: string): boolean {
  return pathname === "/docs" || pathname.startsWith("/docs/") || pathname === "/docs.md";
}

/** The internal path to rewrite a request to, or null to serve it as it is. */
export function markdownRewrite(pathname: string, accept: string | null): string | null {
  if (!isDocsPath(pathname)) return null;
  if (pathname.endsWith(".md")) return fromMdPath(pathname);
  return prefersMarkdown(accept) ? fromPagePath(pathname) : null;
}
