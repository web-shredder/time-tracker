import { NextResponse, type NextRequest } from "next/server";
import { getSession } from "@/lib/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { createRateLimiter } from "@/server/assistant/rate-limit";
import { appOrigin, calendarConfig } from "@/server/calendar/config";
import { authUrl, SCOPE_CALENDAR_LIST, SCOPE_EVENTS } from "@/server/calendar/google";
import { cookieOptions, OAUTH_COOKIE, sealCookie, stateKey } from "@/server/calendar/oauth";
import { pkcePair, randomToken, signState, STATE_TTL_SECONDS } from "@/server/calendar/state";

// GET /api/google/calendar/start?w=<slug>[&calendars=1]
// The "Connect Google Calendar" control links here. Sends the signed-in person to Google's
// consent screen for read-only access to their calendar events (and, with calendars=1, to the
// list of their calendars), with a state bound to their membership and a PKCE challenge.

/** Ten starts a minute per person, per server instance. */
const limiter = createRateLimiter(10, 60_000);
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

export async function GET(request: NextRequest) {
  const cfg = calendarConfig(request.nextUrl.origin);
  if (!cfg) return new NextResponse("Google Calendar is not set up on this server.", { status: 404 });

  const slug = request.nextUrl.searchParams.get("w") ?? "";
  // calendarConfig is null without a trusted origin, so this is set.
  const origin = appOrigin(request.nextUrl.origin) ?? "";
  const session = await getSession();
  if (!session) {
    const next = SLUG.test(slug) ? `/w/${slug}/time` : "/";
    return NextResponse.redirect(new URL(`/sign-in?next=${encodeURIComponent(next)}`, origin));
  }
  const membership = SLUG.test(slug) ? session.memberships.find((m) => m.slug === slug) : undefined;
  if (!membership) return new NextResponse("Workspace not found.", { status: 404 });

  if (!limiter.take(session.userId)) {
    return new NextResponse("Too many attempts. Wait a minute and try again.", { status: 429, headers: { "retry-after": "60" } });
  }

  // A first connect and a reconnect ask for consent, which is when Google returns a refresh token.
  const supabase = await createServerSupabase();
  const { data: existing } = await supabase
    .from("calendar_connections")
    .select("google_email, needs_reconnect")
    .eq("member_id", membership.memberId)
    .maybeSingle<{ google_email: string | null; needs_reconnect: boolean }>();
  const listCalendars = request.nextUrl.searchParams.get("calendars") === "1";

  const nonce = randomToken(24);
  const { verifier, challenge } = pkcePair();
  const state = signState(
    { m: membership.memberId, w: membership.slug, n: nonce, exp: Math.floor(Date.now() / 1000) + STATE_TTL_SECONDS, ...(listCalendars ? { c: 1 as const } : {}) },
    stateKey(cfg.key),
  );
  const url = authUrl(cfg.oauth, {
    state,
    challenge,
    loginHint: existing?.google_email ?? session.email ?? null,
    scopes: listCalendars ? [SCOPE_EVENTS, SCOPE_CALENDAR_LIST] : [SCOPE_EVENTS],
    consent: !existing || existing.needs_reconnect,
  });

  const response = NextResponse.redirect(url, 302);
  response.headers.set("cache-control", "no-store");
  response.cookies.set(OAUTH_COOKIE, sealCookie({ n: nonce, v: verifier }, cfg.key, membership.memberId), cookieOptions(STATE_TTL_SECONDS));
  return response;
}
