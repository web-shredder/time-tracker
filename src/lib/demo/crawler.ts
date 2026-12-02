// Link-preview and search crawlers, told apart from a person's browser by user agent. They may read
// the /demo page, never start the demo (docs/setup/DEMO.md). No imports: the proxy and the /demo
// page's browser code both use it.

const CRAWLER =
  /bot\b|crawler|spider|slurp|facebookexternalhit|facebookcatalog|embedly|link preview|whatsapp|skypeuripreview|vkshare|pinterest|mastodon|curl\/|wget\/|python-requests|go-http-client/i;

/** True when a user agent is missing or looks like a crawler, link previewer or script rather than a person's browser. */
export function isCrawler(userAgent: string | null | undefined): boolean {
  return !userAgent || CRAWLER.test(userAgent);
}
