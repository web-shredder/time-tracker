import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import {
  DEMO_COOKIE,
  DEMO_COOKIE_MAX_AGE,
  DEMO_HEADER,
  demoCookieValue,
  demoHeaderValue,
  demoPathSlug,
  readDemoCookie,
} from "@/lib/demo/token";
import { isCrawler } from "@/lib/demo/crawler";
import { isDocsPath, markdownRewrite } from "@/app/help/markdown-path";
import { safeNext } from "@/lib/safe-next";
import { supabasePublishableKey, supabaseUrl } from "@/lib/supabase/env";
import { createRateLimiter } from "@/server/assistant/rate-limit";

/**
 * Paths that need a signed-in person. Workspace membership is checked by each page. Every other
 * path is reachable signed out, including the public home (/), /privacy and /terms, which Google
 * requires to be public for the OAuth consent screen, and the docs under /docs, which a
 * person reads before they have an account.
 */
export function needsSession(pathname: string): boolean {
  return (
    pathname.startsWith("/w/") ||
    pathname === "/start" ||
    pathname.startsWith("/start/") ||
    pathname === "/workspaces" ||
    pathname === "/account" ||
    pathname === "/install"
  );
}

// The public demo (docs/setup/DEMO.md). Limits per IP address, counted in memory on each server
// instance as the app's other limits are: starting the demo at /demo/start, and requests for the demo's pages.
export const DEMO_STARTS_PER_MINUTE = 10;
export const DEMO_REQUESTS_PER_MINUTE = 240;
const demoStarts = createRateLimiter(DEMO_STARTS_PER_MINUTE);
const demoRequests = createRateLimiter(DEMO_REQUESTS_PER_MINUTE);

function clientIp(request: NextRequest): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
}

function tooMany(retryAfter: number): NextResponse {
  return new NextResponse("Too many requests for the demo. Try again in a minute.", {
    status: 429,
    headers: { "Retry-After": String(Math.max(1, retryAfter)), "Content-Type": "text/plain; charset=utf-8", "X-Robots-Tag": "noindex" },
  });
}

let demoSlugCache: { slug: string | null; at: number } | null = null;

/** The slug of the workspace that is the public demo, or null; asked at most once a minute per instance. */
async function publicDemoSlug(now = Date.now()): Promise<string | null> {
  if (demoSlugCache && now - demoSlugCache.at < 60_000) return demoSlugCache.slug;
  try {
    const res = await fetch(`${supabaseUrl()}/rest/v1/rpc/public_demo_slug`, {
      method: "POST",
      headers: { apikey: supabasePublishableKey(), "Content-Type": "application/json" },
      body: "{}",
      cache: "no-store",
    });
    const slug = res.ok ? ((await res.json()) as unknown) : null;
    demoSlugCache = { slug: typeof slug === "string" ? slug : null, at: now };
  } catch {
    demoSlugCache = { slug: null, at: now };
  }
  return demoSlugCache.slug;
}

/** Forgets the cached demo slug (tests). */
export function resetDemoCache(): void {
  demoSlugCache = null;
}

/** The address that starts the demo: the /demo page's "Open the demo" form posts here. */
export const DEMO_START_PATH = "/demo/start";

/**
 * True when a POST to start the demo comes from one of this app's own pages. Browsers send
 * Sec-Fetch-Site and Origin with a form post; a post from another website is refused, so no other
 * website can start the demo in a visitor's browser. A client that sends neither (a script) only
 * sets a cookie on itself.
 */
export function sameOrigin(request: NextRequest): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return false;
  const origin = request.headers.get("origin");
  if (!origin) return true;
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? request.nextUrl.host;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * /demo/start: sets the demo cookie and sends the visitor to the demo's Time screen. No account, no
 * form fields. The /demo page posts here from its "Open the demo" button and, for a person with
 * JavaScript on, by itself right after it loads. A GET (a typed address, a crawler following a link)
 * and a crawler's post go back to /demo without a cookie; a post from another website is refused.
 * Without a public demo the answer is not found.
 */
async function startDemo(request: NextRequest): Promise<NextResponse> {
  const back = () => {
    const url = request.nextUrl.clone();
    url.pathname = "/demo";
    url.search = "";
    const res = NextResponse.redirect(url, 303);
    res.headers.set("X-Robots-Tag", "noindex");
    return res;
  };
  if (request.method !== "POST" || isCrawler(request.headers.get("user-agent"))) return back();
  if (!sameOrigin(request)) {
    return new NextResponse("The demo starts from its own page.", {
      status: 403,
      headers: { "Content-Type": "text/plain; charset=utf-8", "X-Robots-Tag": "noindex" },
    });
  }
  const ip = clientIp(request);
  if (!demoStarts.take(ip)) return tooMany(demoStarts.retryAfter(ip));
  const slug = await publicDemoSlug();
  const value = slug ? demoCookieValue(slug) : null;
  if (!slug || !value) {
    return new NextResponse("Not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", "X-Robots-Tag": "noindex" } });
  }
  const url = request.nextUrl.clone();
  url.pathname = `/w/${slug}/time`;
  url.search = "";
  const response = NextResponse.redirect(url, 303);
  response.cookies.set(DEMO_COOKIE, value, {
    httpOnly: true,
    secure: request.nextUrl.protocol === "https:",
    sameSite: "lax",
    path: "/",
    maxAge: DEMO_COOKIE_MAX_AGE,
  });
  response.headers.set("X-Robots-Tag", "noindex");
  return response;
}

/**
 * Refreshes the Supabase session cookies on every page request, and sends signed-out
 * requests for workspace pages and /start to /sign-in?next=<path>. A request for the demo
 * workspace's pages from a browser with the demo cookie goes on as the demo instead.
 */
export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (pathname === DEMO_START_PATH) return startDemo(request);

  // Docs pages as Markdown: at their address plus .md, or when the Accept header asks
  // for text/markdown (src/app/help/markdown-path.ts). These are public, so the session is not read.
  const markdown = markdownRewrite(pathname, request.headers.get("accept"));
  if (markdown) {
    const url = request.nextUrl.clone();
    url.pathname = markdown;
    url.search = "";
    return NextResponse.rewrite(url);
  }

  // The demo applies only to the workspace the cookie names, and only on its own paths.
  const cookieSlug = readDemoCookie(request.cookies.get(DEMO_COOKIE)?.value);
  const demoSlug = cookieSlug && demoPathSlug(pathname) === cookieSlug ? cookieSlug : null;
  if (demoSlug) {
    const ip = clientIp(request);
    if (!demoRequests.take(ip)) return tooMany(demoRequests.retryAfter(ip));
  }
  const demoHeader = demoSlug ? demoHeaderValue(demoSlug) : null;

  // The request headers passed on: never a demo header from the browser, and the proxy's own for the demo.
  const forwarded = () => {
    const headers = new Headers(request.headers);
    headers.delete(DEMO_HEADER);
    if (demoHeader) headers.set(DEMO_HEADER, demoHeader);
    return headers;
  };
  const next = () => {
    const res = NextResponse.next({ request: { headers: forwarded() } });
    if (demoHeader) res.headers.set("X-Robots-Tag", "noindex, nofollow");
    return res;
  };

  let response = next();

  const supabase = createServerClient(supabaseUrl(), supabasePublishableKey(), {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = next();
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
        for (const [key, value] of Object.entries(headers ?? {})) {
          response.headers.set(key, value);
        }
      },
    },
  });

  // getClaims verifies the token and refreshes an expired session. Pages still authorize
  // with getUser() through getSession(); this check only decides the redirect.
  const { data } = await supabase.auth.getClaims();
  const signedIn = Boolean(data?.claims?.sub);

  if (!signedIn && !demoHeader && needsSession(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = "/sign-in";
    url.search = "";
    const back = safeNext(`${pathname}${search}`);
    if (back) url.searchParams.set("next", back);
    const redirect = NextResponse.redirect(url);
    for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
    return redirect;
  }

  // The home page is a static page for signed-out visitors. A signed-in person goes on through
  // /sign-in, which sends them to their first workspace or to /start.
  if (signedIn && pathname === "/") {
    const url = request.nextUrl.clone();
    url.pathname = "/sign-in";
    url.search = "";
    const redirect = NextResponse.redirect(url);
    for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
    return redirect;
  }

  // The API names its docs (RFC 8631), and docs pages vary with Accept since they also answer in Markdown.
  if (pathname.startsWith("/api/v2")) response.headers.set("Link", '</docs/api>; rel="service-doc", </api/v2/openapi.json>; rel="service-desc"');
  if (isDocsPath(pathname)) response.headers.append("Vary", "Accept");

  return response;
}

export const config = {
  matcher: [
    // Every path except static files, image optimization and files with an extension.
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|xml)$).*)",
  ],
};
