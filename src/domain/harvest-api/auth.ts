// What a Harvest client sends to authenticate, read the way Harvest reads it: the token in
// "Authorization: Bearer <token>" (or, only where a workspace turned it on and only for GET
// requests, the access_token query parameter; dispatch.ts decides), the account in the
// Harvest-Account-Id header or the account_id query parameter, and a User-Agent header, without
// which Harvest answers 400. Here the account is the workspace's account id (shown in Settings,
// API tokens) or its slug.

import { apiError, missingAccount, noCredentials, UNAUTHORIZED, type ApiError } from "./errors";

const TOKEN = /^tt_[A-Za-z0-9_-]{20,100}$/;

export type Credentials = { token: string; account: string; fromQuery: boolean };

export const QUERY_TOKEN_REFUSED =
  "Send the token in the Authorization header: Authorization: Bearer <token>. Tokens in the URL are accepted only for GET requests, and only when an owner or admin turns on Accept API tokens in the URL in Settings, API tokens.";

export function readCredentials(headers: Headers, query: URLSearchParams): { ok: true; value: Credentials } | { ok: false; error: ApiError } {
  const ua = headers.get("user-agent");
  if (!ua || ua.trim() === "") return { ok: false, error: apiError(400, "Send a User-Agent header that names your application, such as MyApp (admin@example.com).") };
  const auth = headers.get("authorization");
  let token: string | null = null;
  let fromQuery = false;
  if (auth) {
    // Harvest answers a request with no Bearer credentials (no header, or another scheme such as
    // Basic) with an empty 404, and "Bearer" with a bad or empty token with 401 invalid_token.
    if (!/^Bearer(\s|$)/i.test(auth.trim())) return { ok: false, error: noCredentials() };
    const m = /^Bearer\s+(\S+)\s*$/i.exec(auth.trim());
    token = m ? m[1] : null;
  } else if (query.has("access_token")) {
    token = query.get("access_token");
    fromQuery = true;
  } else {
    return { ok: false, error: noCredentials() };
  }
  if (!token || !TOKEN.test(token)) return { ok: false, error: apiError(401, UNAUTHORIZED) };
  const account = (headers.get("harvest-account-id") ?? query.get("account_id") ?? "").trim();
  // Harvest's answer to a request without an account id: 400 bad_request.
  if (!account) return { ok: false, error: missingAccount() };
  if (account.length > 64) return { ok: false, error: apiError(401, UNAUTHORIZED) };
  return { ok: true, value: { token, account, fromQuery } };
}

/** True when the account the client sent names this workspace: its account id or its slug. */
export function accountMatches(account: string, workspace: { accountId: number; slug: string }): boolean {
  if (/^\d+$/.test(account)) return Number(account) === Number(workspace.accountId);
  return account.toLowerCase() === workspace.slug.toLowerCase();
}
