import { createHmac, timingSafeEqual } from "node:crypto";

// The public demo's two signed values (docs/setup/DEMO.md):
//
// - The visitor's cookie (DEMO_COOKIE), set by the proxy at /demo: the demo workspace's slug and an
//   expiry, signed. It is httpOnly and holds no Supabase credential; it only tells the proxy that
//   this browser asked for the demo.
// - A request header (DEMO_HEADER) that the proxy adds to a request for a page or route of that
//   workspace (/w/<slug>/..., /api/w/<slug>/...). Server code reads the demo with the demo identity
//   only when this header is present and its signature matches; the proxy removes any copy the
//   browser sends, and the signature stops a forged one on a path the proxy does not run on.
//
// Both are signed with HMAC-SHA256 under a key derived from SUPABASE_SECRET_KEY, which only the
// server has. Without that key the demo is off.

export const DEMO_COOKIE = "tt_demo";
export const DEMO_HEADER = "x-demo-workspace";
/** How long the cookie lasts: it grants only what the public demo shows anyone. */
export const DEMO_COOKIE_MAX_AGE = 7 * 24 * 60 * 60;

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

function key(secret: string | undefined = process.env.SUPABASE_SECRET_KEY): Buffer | null {
  if (!secret) return null;
  return createHmac("sha256", secret).update("public-demo-v1").digest();
}

function sign(k: Buffer, value: string): string {
  return createHmac("sha256", k).update(value).digest("base64url");
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** The cookie value for the demo workspace with this slug, valid until now + max age; null without a key. */
export function demoCookieValue(slug: string, now = Date.now(), secret?: string): string | null {
  const k = key(secret);
  if (!k || !SLUG.test(slug)) return null;
  const expires = Math.floor(now / 1000) + DEMO_COOKIE_MAX_AGE;
  const body = `v1.${slug}.${expires}`;
  return `${body}.${sign(k, `cookie:${body}`)}`;
}

/** The demo slug a cookie value names, when its signature matches and it has not expired. */
export function readDemoCookie(value: string | undefined | null, now = Date.now(), secret?: string): string | null {
  const k = key(secret);
  if (!k || !value || value.length > 200) return null;
  const parts = value.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") return null;
  const [, slug, expires, signature] = parts;
  if (!SLUG.test(slug) || !/^\d{1,12}$/.test(expires)) return null;
  if (!same(signature, sign(k, `cookie:v1.${slug}.${expires}`))) return null;
  if (Number(expires) * 1000 <= now) return null;
  return slug;
}

/** The header value the proxy adds for a request in the demo workspace with this slug. */
export function demoHeaderValue(slug: string, secret?: string): string | null {
  const k = key(secret);
  if (!k || !SLUG.test(slug)) return null;
  return `${slug}.${sign(k, `header:${slug}`)}`;
}

/** The demo slug a header value names, when its signature matches. */
export function readDemoHeader(value: string | undefined | null, secret?: string): string | null {
  const k = key(secret);
  if (!k || !value || value.length > 200) return null;
  const dot = value.indexOf(".");
  if (dot <= 0) return null;
  const slug = value.slice(0, dot);
  if (!SLUG.test(slug)) return null;
  return same(value.slice(dot + 1), sign(k, `header:${slug}`)) ? slug : null;
}

/**
 * The workspace slug of a path the demo covers: the workspace's pages and its routes under
 * /api/w/<slug>/. Other paths (sign-in, account, installation, other APIs) never run as the demo.
 */
export function demoPathSlug(pathname: string): string | null {
  const m = /^\/(?:api\/)?w\/([^/]+)(?:\/|$)/.exec(pathname);
  return m ? decodeURIComponent(m[1]) : null;
}
