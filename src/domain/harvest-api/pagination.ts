// Page-number pagination in the shape of Harvest API v2: page and per_page in, and on every list
// the collection plus per_page, total_pages, total_entries, next_page, previous_page, page and
// links (first, next, previous, last). per_page is 1 to 2000 and defaults to 2000; a value outside
// that range is refused with 422, as Harvest does. The links carry the request's other query
// parameters, so a client that follows links.next keeps its filters. Harvest also issues cursor
// links on some lists; this API issues page links only, which such a client follows the same way.

export const PER_PAGE_MAX = 2000;
export const PER_PAGE_DEFAULT = 2000;
/** Pages past this are refused: page times per_page stays well inside a database offset. */
export const PAGE_MAX = 100_000;

export type Paging = { page: number; perPage: number };

export function parsePaging(params: URLSearchParams): { ok: true; value: Paging } | { ok: false; error: string } {
  const rawPage = params.get("page");
  const rawPer = params.get("per_page");
  let page = 1;
  let perPage = PER_PAGE_DEFAULT;
  if (rawPage !== null && rawPage !== "") {
    if (!/^\d{1,7}$/.test(rawPage) || Number(rawPage) < 1 || Number(rawPage) > PAGE_MAX) return { ok: false, error: "Invalid page parameter" };
    page = Number(rawPage);
  }
  if (rawPer !== null && rawPer !== "") {
    if (!/^\d{1,5}$/.test(rawPer) || Number(rawPer) < 1 || Number(rawPer) > PER_PAGE_MAX) return { ok: false, error: "Invalid per_page parameter" };
    perPage = Number(rawPer);
  }
  return { ok: true, value: { page, perPage } };
}

export type Envelope = {
  per_page: number;
  total_pages: number;
  total_entries: number;
  next_page: number | null;
  previous_page: number | null;
  page: number;
  links: { first: string; next: string | null; previous: string | null; last: string };
};

/** The page fields and links for `total` rows. `url` is the request URL; its query is kept. */
export function envelope(total: number, paging: Paging, url: URL): Envelope {
  const totalPages = Math.max(1, Math.ceil(total / paging.perPage));
  const link = (page: number) => {
    const u = new URL(url.toString());
    u.searchParams.delete("access_token");
    u.searchParams.delete("cursor");
    u.searchParams.set("page", String(page));
    u.searchParams.set("per_page", String(paging.perPage));
    return u.toString();
  };
  const next = paging.page < totalPages ? paging.page + 1 : null;
  const previous = paging.page > 1 ? Math.min(paging.page - 1, totalPages) : null;
  return {
    per_page: paging.perPage,
    total_pages: totalPages,
    total_entries: total,
    next_page: next,
    previous_page: previous,
    page: paging.page,
    links: {
      first: link(1),
      next: next === null ? null : link(next),
      previous: previous === null ? null : link(previous),
      last: link(totalPages),
    },
  };
}

/** One page of rows that are all in memory, with its envelope, under the collection key. */
export function pageOf<T>(key: string, rows: T[], paging: Paging, url: URL): Record<string, unknown> {
  const start = (paging.page - 1) * paging.perPage;
  return { [key]: rows.slice(start, start + paging.perPage), ...envelope(rows.length, paging, url) };
}
