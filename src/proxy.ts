import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { safeNext } from "@/lib/safe-next";
import { supabasePublishableKey, supabaseUrl } from "@/lib/supabase/env";

/**
 * Paths that need a signed-in person. Workspace membership is checked by each page. Every other
 * path is reachable signed out, including the public home (/), /privacy and /terms, which Google
 * requires to be public for the OAuth consent screen, and the help guides under /help, which a
 * person reads before they have an account.
 */
export function needsSession(pathname: string): boolean {
  return (
    pathname.startsWith("/w/") ||
    pathname === "/start" ||
    pathname.startsWith("/start/") ||
    pathname === "/account" ||
    pathname === "/install"
  );
}

/**
 * Refreshes the Supabase session cookies on every page request, and sends signed-out
 * requests for workspace pages and /start to /sign-in?next=<path>.
 */
export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(supabaseUrl(), supabasePublishableKey(), {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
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

  const { pathname, search } = request.nextUrl;
  if (!signedIn && needsSession(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = "/sign-in";
    url.search = "";
    const next = safeNext(`${pathname}${search}`);
    if (next) url.searchParams.set("next", next);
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

  return response;
}

export const config = {
  matcher: [
    // Every path except static files, image optimization and files with an extension.
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|xml)$).*)",
  ],
};
