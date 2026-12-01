import { NextResponse, type NextRequest } from "next/server";
import { afterSignIn } from "@/lib/auth/after-sign-in";
import { createServerSupabase } from "@/lib/supabase/server";

/**
 * Google returns here through Supabase with ?code=. Exchanges the code for a session (PKCE;
 * the verifier is in a cookie set by the browser client), links memberships, and redirects
 * to `next`, the first workspace, or /start.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const code = searchParams.get("code");
  const next = searchParams.get("next");

  const fail = (reason: "callback" | "denied") => {
    const url = new URL("/sign-in", request.url);
    url.searchParams.set("error", reason);
    return NextResponse.redirect(url);
  };

  if (searchParams.get("error") === "access_denied") return fail("denied");
  if (!code) return fail("callback");

  const supabase = await createServerSupabase();
  const { data, error } = await supabase.auth.exchangeCodeForSession(code);
  if (error || !data.user) return fail("callback");

  const destination = await afterSignIn(supabase, data.user.id, next);
  return NextResponse.redirect(new URL(destination, request.url));
}
