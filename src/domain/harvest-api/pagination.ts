// Page-number pagination in the shape of Harvest API v2: page and per_page in, and on every list
// the collection plus per_page, total_pages, total_entries, next_page, previous_page, page and
// links (first, next, previous, last). per_page is 1 to 2000 and defaults to 2000. A bad page or
// per_page is refused with 400 and Harvest's message. Each link keeps the request's other query
// parameters, so a client that follows links.next keeps its filters, and adds ref with the keys in
// alphabetical order, as Harvest writes them. As in Harvest, the first page links to the next by a
// cursor; see envelope().

import { BAD_PAGE, BAD_PER_PAGE } from "./errors";

export const PER_PAGE_MAX = 2000;
export const PER_PAGE_DEFAULT = 2000;
/** A larger page is read as this one, so page times per_page stays well inside a database offset. */
export const PAGE_MAX = 100_000;

/** cursor is true when the request named its page by a cursor (Harvest's cursor pagination). */
export type Paging = { page: number; perPage: number; cursor?: boolean };

export const BAD_CURSOR = "Invalid cursor parameter: must be a valid base64 encoded JSON string";

/**
 * A cursor as this API writes it: base64url JSON, {"after":{"page":n}} for the page after page n
 * and {"before":{"page":n}} for the page before it. Harvest's own cursors carry a record id; a
 * client treats either as opaque and sends it back as it came.
 */
export function encodeCursor(dir: "after" | "before", page: number): string {
  return Buffer.from(JSON.stringify({ [dir]: { page } }), "utf8").toString("base64url");
}

/** The page a cursor names, or null when it is not one of this API's cursors. */
export function decodeCursor(cursor: string): number | null {
  if (cursor.length > 200 || !/^[A-Za-z0-9_\-+/=]+$/.test(cursor)) return null;
  try {
    const v = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as Record<string, { page?: unknown }>;
    const after = v?.after?.page;
    const before = v?.before?.page;
    if (typeof after === "number" && Number.isSafeInteger(after) && after >= 0) return after + 1;
    if (typeof before === "number" && Number.isSafeInteger(before) && before >= 2) return before - 1;
    return null;
  } catch {
    return null;
  }
}

/**
 * page, per_page and cursor. A bad page or per_page is Harvest's 400; a cursor that is not one this
 * API wrote is Harvest's 422. A cursor wins over page, as in Harvest.
 */
export function parsePaging(params: URLSearchParams): { ok: true; value: Paging } | { ok: false; error: string; status: 400 | 422 } {
  const rawPage = params.get("page");
  const rawPer = params.get("per_page");
  const rawCursor = params.get("cursor");
  let page = 1;
  let perPage = PER_PAGE_DEFAULT;
  if (rawPer !== null && rawPer !== "") {
    if (!/^-?\d+$/.test(rawPer.trim())) return { ok: false, error: BAD_PER_PAGE.notInteger, status: 400 };
    const n = Number(rawPer.trim());
    if (n < 1 || n > PER_PAGE_MAX) return { ok: false, error: BAD_PER_PAGE.range, status: 400 };
    perPage = n;
  }
  if (rawCursor !== null && rawCursor !== "") {
    const n = decodeCursor(rawCursor.trim());
    if (n === null) return { ok: false, error: BAD_CURSOR, status: 422 };
    return { ok: true, value: { page: Math.min(n, PAGE_MAX), perPage, cursor: true } };
  }
  if (rawPage !== null && rawPage !== "") {
    if (!/^-?\d+$/.test(rawPage.trim())) return { ok: false, error: BAD_PAGE.notInteger, status: 400 };
    const n = Number(rawPage.trim());
    if (n < 1) return { ok: false, error: BAD_PAGE.tooSmall, status: 400 };
    // Harvest has no upper bound; past PAGE_MAX the page is past the end of any list here.
    page = Math.min(n, PAGE_MAX);
  }
  return { ok: true, value: { page, perPage } };
}

export type Envelope = {
  per_page: number;
  total_pages: number;
  total_entries: number;
  next_page: number | null;
  previous_page: number | null;
  page: number | null;
  links: { first: string; next: string | null; previous: string | null; last: string };
};

/**
 * The page fields and links for `total` rows. `url` is the request URL; its query is kept. As in
 * Harvest: the first page links to the next by a cursor (ref=next_cursor); a page read by a cursor
 * has page, next_page and previous_page null and links on by cursors (next_cursor,
 * previous_cursor); any other page links by page number. first and last are page links.
 */
export function envelope(total: number, paging: Paging, url: URL): Envelope {
  const totalPages = Math.max(1, Math.ceil(total / paging.perPage));
  const base = () => {
    const u = new URL(url.toString());
    for (const key of ["access_token", "cursor", "ref", "page"]) u.searchParams.delete(key);
    u.searchParams.set("per_page", String(paging.perPage));
    return u;
  };
  const done = (u: URL) => {
    u.searchParams.sort();
    return u.toString();
  };
  const link = (page: number, ref: "first" | "next" | "previous" | "last") => {
    const u = base();
    u.searchParams.set("page", String(page));
    u.searchParams.set("ref", ref);
    return done(u);
  };
  const cursorLink = (dir: "after" | "before") => {
    const u = base();
    u.searchParams.set("cursor", encodeCursor(dir, paging.page));
    u.searchParams.set("ref", dir === "after" ? "next_cursor" : "previous_cursor");
    return done(u);
  };
  const next = paging.page < totalPages ? paging.page + 1 : null;
  const previous = paging.page > 1 ? Math.min(paging.page - 1, totalPages) : null;
  const byCursor = paging.cursor === true;
  return {
    per_page: paging.perPage,
    total_pages: totalPages,
    total_entries: total,
    next_page: byCursor ? null : next,
    previous_page: byCursor ? null : previous,
    page: byCursor ? null : paging.page,
    links: {
      first: link(1, "first"),
      next: next === null ? null : byCursor || paging.page === 1 ? cursorLink("after") : link(next, "next"),
      previous: previous === null ? null : byCursor && previous === paging.page - 1 ? cursorLink("before") : link(previous, "previous"),
      last: link(totalPages, "last"),
    },
  };
}

/** One page of rows that are all in memory, with its envelope, under the collection key. */
export function pageOf<T>(key: string, rows: T[], paging: Paging, url: URL): Record<string, unknown> {
  const start = (paging.page - 1) * paging.perPage;
  return { [key]: rows.slice(start, start + paging.perPage), ...envelope(rows.length, paging, url) };
}
