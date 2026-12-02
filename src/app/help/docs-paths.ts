// Addresses of the docs. The docs are served under /docs (src/app/docs). Their content and
// components stay in src/app/help: the guides in _content and the API reference in api/. Before
// the docs moved, they were under /help; next.config.ts redirects those addresses permanently.
// No imports, so the proxy and client components can use this file.

export const DOCS = "/docs";
export const API_DOCS = "/docs/api";

export function guideHref(slug: string): string {
  return `${DOCS}/${slug}`;
}

export function apiHref(slug?: string): string {
  return slug ? `${API_DOCS}/${slug}` : API_DOCS;
}

/** An address written for the old /help area, as its /docs address. Other addresses are unchanged. */
export function docsHref(href: string): string {
  if (href === "/help") return DOCS;
  if (href.startsWith("/help/") || href.startsWith("/help#")) return `${DOCS}${href.slice(5)}`;
  return href;
}

/** The address of a page's Markdown: /docs/api/time-entries -> /docs/api/time-entries.md. */
export function mdHref(path: string): string {
  const [p, hash] = path.split("#");
  return `${p}.md${hash ? `#${hash}` : ""}`;
}
