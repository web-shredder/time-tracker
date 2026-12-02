import { ROUTES } from "@/domain/harvest-api/routes";
import { apiPages } from "../../help/api/_content";
import { ListPicture, shareImage } from "../../_public/og";

/** Up to six endpoints, each path short enough to read: no /v2 prefix, every {..._id} as {id}. */
function endpointRows(routes: { method: string; path: string }[]) {
  const seen = new Set<string>();
  const rows: { tag: string; label: string }[] = [];
  for (const r of routes) {
    const label = r.path.replace(/^\/v2/, "").replace(/\{[a-z_]+\}/g, "{id}");
    if (seen.has(`${r.method} ${label}`) || label.length > 22) continue;
    seen.add(`${r.method} ${label}`);
    rows.push({ tag: r.method, label });
  }
  return rows.slice(0, 6);
}

/** The preview of an API reference page: its title drawn in, and its endpoints (or the API's pages) beside it. */
export function apiImage(slug: string | null) {
  const page = slug ? apiPages().find((p) => p.slug === slug) : null;
  const title = page?.title ?? "API reference";
  const routes = slug ? ROUTES.filter((r) => r.page === slug && r.support !== "not_supported") : [];
  const picture = endpointRows(routes).length ? (
    <ListPicture title="Endpoints under /api/v2" rows={endpointRows(routes)} />
  ) : (
    <ListPicture title="Pages" rows={apiPages().filter((p) => p.slug !== slug).slice(0, 6).map((p) => ({ label: p.title }))} />
  );
  return shareImage({
    headline: title,
    line: slug ? "API reference" : "For your own scripts and tools.",
    picture,
    headlineSize: title.length > 24 ? 60 : 80,
  });
}
