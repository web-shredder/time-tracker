// Error bodies of the Harvest-compatible API, in the shapes the real Harvest API v2 returns
// (compared side by side on 2026-12-01, docs/api/COMPATIBILITY.md):
//   - 401: {"error": "invalid_token", "error_description": ...}, an OAuth-style body.
//   - 404 for a record: {"status": 404, "error": "Not Found"}, with no message.
//   - 400 and 422: {"message": ...} only, such as "Name can't be blank".
//   - An unknown path, or a known path with a method it does not take: 404 with an HTML page.
//   - Invalid JSON in a body: 400 with an HTML page.
//   - No account id: 400 {"error": "bad_request", "error_description": ...}.
//   - No token (no Authorization header, or one that is not Bearer): 404 with an empty body.
//   - An account id that is not the token's workspace: 404 in text/plain, "No such account."
// Harvest has no 405. Errors this app adds (403, 413, 429, 500) keep status, error and message, so
// a client reading any of those finds it.

export type ApiError = { status: number; body: Record<string, unknown> | string; headers?: Record<string, string> };

const PHRASES: Record<number, string> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  413: "Payload Too Large",
  415: "Unsupported Media Type",
  422: "Unprocessable Entity",
  429: "Too Many Requests",
  500: "Internal Server Error",
};

export function apiError(status: number, message: string, headers?: Record<string, string>): ApiError {
  if (status === 401) return { status, body: { error: "invalid_token", error_description: message }, headers };
  if (status === 404) return { status, body: { status: 404, error: "Not Found" }, headers };
  if (status === 400 || status === 422) return { status, body: { message }, headers };
  return { status, body: { status, error: PHRASES[status] ?? "Error", message }, headers };
}

const page = (title: string) =>
  `<!DOCTYPE html>\n<html>\n<head><meta charset="utf-8"><title>${title}</title></head>\n<body><h1>${title}</h1></body>\n</html>\n`;

/** An unknown path, or a known path with a method it does not take: Harvest's HTML 404. */
export function htmlNotFound(): ApiError {
  return { status: 404, body: page("The page you were looking for doesn't exist (404)"), headers: { "Content-Type": "text/html; charset=utf-8" } };
}

/** A body that is not valid JSON: Harvest's HTML 400. */
export function htmlBadRequest(): ApiError {
  return { status: 400, body: page("Bad Request (400)"), headers: { "Content-Type": "text/html; charset=utf-8" } };
}

/**
 * No credentials: Harvest's 404 with an empty JSON body. WWW-Authenticate tells a client that reads
 * it which scheme to use; Harvest's clients do not depend on its absence.
 */
export function noCredentials(): ApiError {
  return { status: 404, body: "", headers: { "Content-Type": "application/json; charset=utf-8", "WWW-Authenticate": 'Bearer realm="api"' } };
}

/** No account id sent. */
export function missingAccount(): ApiError {
  return { status: 400, body: { error: "bad_request", error_description: "Harvest-Account-Id header required" } };
}

/** An account id that is not the token's workspace. */
export function noSuchAccount(): ApiError {
  return { status: 404, body: "No such account.", headers: { "Content-Type": "text/plain; charset=utf-8" } };
}

export const UNAUTHORIZED = "The access token provided is expired, revoked, malformed or invalid for other reasons.";
export const NOT_FOUND = "Not found.";
export const FORBIDDEN_ROLE = "Your role cannot do this. The token acts as the person who created it, with that person's access.";

/** Harvest's messages for bad list parameters (400). */
export const BAD_PAGE = { notInteger: "Invalid page parameter: must be an integer", tooSmall: "Invalid page parameter: must be greater than 0" };
export const BAD_PER_PAGE = { notInteger: "Invalid per_page parameter: must be an integer", range: "Invalid per_page parameter: must be from 1 to 2000" };
export const badDate = (name: string, value: string) => `Invalid ${name} date provided: ${JSON.stringify(value)}`;
export const badDateTime = (name: string, value: string) => `Invalid ${name} datetime provided: ${JSON.stringify(value)}`;
export const missingParam = (name: string) => `Cannot complete your request. Parameter is missing or the value is empty: ${name}`;
export const BAD_TIMEFRAME = "Invalid timeframe: must not exceed 1 year";

/** Harvest's validation wording for absent required fields: "Spent date can't be blank". */
export function blank(fields: string[]): string {
  return fields.map((f) => `${humanize(f)} can't be blank`).join(", ");
}

/** project_id to Project, spent_date to Spent date, as Rails humanizes attribute names. */
export function humanize(field: string): string {
  const s = field.replace(/_id$/, "").replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}
