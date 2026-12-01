import { NextResponse, type NextRequest } from "next/server";
import { getSession } from "@/lib/session";
import { appOrigin, calendarConfig } from "@/server/calendar/config";
import { exchangeCode, primaryCalendarName, SCOPE_EVENTS } from "@/server/calendar/google";
import { cookieOptions, OAUTH_COOKIE, openCookie, stateKey } from "@/server/calendar/oauth";
import { checkCallback } from "@/server/calendar/state";
import { saveTokens } from "@/server/calendar/store";

// GET /api/google/calendar/callback?code=...&state=...
// Google returns here after the consent screen. The state must be signed by this server, unexpired,
// made for a membership of the signed-in person, and carry the nonce in this browser's cookie,
// which is deleted here so the state works once. The redirect goes only to a path on this app
// built from the verified workspace slug.

export async function GET(request: NextRequest) {
  const cfg = calendarConfig(request.nextUrl.origin);
  if (!cfg) return new NextResponse("Google Calendar is not set up on this server.", { status: 404 });
  // calendarConfig is null without a trusted origin, so this is set.
  const origin = appOrigin(request.nextUrl.origin) ?? "";
  const params = request.nextUrl.searchParams;

  const done = (path: string) => {
    const response = NextResponse.redirect(new URL(path, origin), 302);
    response.headers.set("cache-control", "no-store");
    response.cookies.set(OAUTH_COOKIE, "", cookieOptions(0));
    return response;
  };

  const session = await getSession();
  if (!session) return done("/sign-in");

  const check = checkCallback(params.get("state"), stateKey(cfg.key), session.memberships, (memberId) =>
    openCookie(request.cookies.get(OAUTH_COOKIE)?.value, cfg.key, memberId),
  );
  if (!check.ok) return done(check.membership ? `/w/${check.membership.slug}/time?calendar=failed` : "/?calendar=failed");
  const { membership, payload, verifier } = check;
  const back = `/w/${membership.slug}/${payload.c ? "calendar" : "time"}`;

  if (params.get("error")) return done(`${back}?calendar=denied`);
  const code = params.get("code");
  if (!code) return done(`${back}?calendar=failed`);

  try {
    const tokens = await exchangeCode(fetch, cfg.oauth, code, verifier);
    // Google's consent screen lets a person leave a scope unchecked.
    if (!tokens.scopes.includes(SCOPE_EVENTS)) return done(`${back}?calendar=scope`);
    const email = tokens.email ?? (await primaryCalendarName(fetch, tokens.accessToken));
    const saved = await saveTokens(membership.memberId, membership.workspaceId, tokens, email, cfg.key);
    return done(`${back}?calendar=${saved ? "connected" : "failed"}`);
  } catch {
    return done(`${back}?calendar=failed`);
  }
}
