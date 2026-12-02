// Error bodies of the Harvest-compatible API. Harvest's documentation names the status codes but
// not one body shape; its clients read `error` and `error_description` on a 401 (an OAuth-style
// body) and `message` on the others. A 401 here is that OAuth body; every other error carries
// status, error (the reason phrase) and message, so a client reading any of those finds it.

export type ApiError = { status: number; body: Record<string, unknown>; headers?: Record<string, string> };

const PHRASES: Record<number, string> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  413: "Payload Too Large",
  415: "Unsupported Media Type",
  422: "Unprocessable Entity",
  429: "Too Many Requests",
  500: "Internal Server Error",
};

export function apiError(status: number, message: string, headers?: Record<string, string>): ApiError {
  if (status === 401) return { status, body: { error: "invalid_token", error_description: message }, headers };
  return { status, body: { status, error: PHRASES[status] ?? "Error", message }, headers };
}

export const UNAUTHORIZED =
  "The access token is missing, expired, revoked or not valid for this account, or its person is no longer active in the workspace.";
export const NOT_FOUND = "Not found.";
export const FORBIDDEN_ROLE = "Your role cannot do this. The token acts as the person who created it, with that person's access.";
