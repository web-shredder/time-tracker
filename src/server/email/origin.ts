// The origin for absolute links in emails. Only configured values are trusted: APP_URL, then the
// platform's production domain (VERCEL_PROJECT_PRODUCTION_URL). A request's Host header can be
// forged, so it is used only outside production (a development server on localhost). In
// production with neither variable set there is no trusted origin, and callers send no email.
//
// No "server-only" import, so tests run it.

export function trustedOrigin(env: Record<string, string | undefined>, requestHost?: { host: string | null; proto: string | null }): string | null {
  const configured = env.APP_URL?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  const production = env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (production) return `https://${production.replace(/\/+$/, "")}`;
  if (env.NODE_ENV === "production" || !requestHost?.host) return null;
  const host = requestHost.host;
  const proto = requestHost.proto ?? (host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "http" : "https");
  return `${proto}://${host}`;
}

export const NO_ORIGIN_ERROR = "Set APP_URL to the app's public address to send emails with links.";
