const BASE = "http://local.invalid";

/**
 * Returns `next` when it is a same-origin path that begins with a single "/", else null.
 * Refuses "//host", "/\\host", absolute URLs, backslashes and control characters, so a
 * sign-in link cannot send a person to another website.
 */
export function safeNext(next: string | null | undefined): string | null {
  if (typeof next !== "string" || next.length === 0 || next.length > 2048) return null;
  if (!next.startsWith("/") || next.startsWith("//")) return null;
  if (next.includes("\\")) return null;
  if (/[\u0000-\u001f\u007f]/.test(next)) return null;
  let url: URL;
  try {
    url = new URL(next, BASE);
  } catch {
    return null;
  }
  if (url.origin !== BASE) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}
