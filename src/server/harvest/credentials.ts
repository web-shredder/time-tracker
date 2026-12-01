// Cleaning what an owner pastes into the import screen. Pure, so the browser and the server use
// the same rules and unit tests cover them.

/**
 * A personal access token as pasted: surrounding spaces, line breaks, quotes and a leading
 * "Bearer " (any case) removed. Returns null when what remains cannot be a token.
 */
export function cleanToken(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let t = raw.replace(/[\r\n\t]/g, " ").trim();
  t = t.replace(/^["'`]+|["'`]+$/g, "").trim();
  t = t.replace(/^(authorization:\s*)?bearer\s+/i, "").trim();
  if (t.length < 10 || t.length > 500 || /\s/.test(t)) return null;
  return t;
}

/** The account ID as pasted, digits only (spaces removed). Returns null when it is not 1 to 12 digits. */
export function cleanAccountId(raw: unknown): string | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const t = String(raw).replace(/\s/g, "");
  return /^\d{1,12}$/.test(t) ? t : null;
}

/** Replaces each occurrence of the token in text, so an error message never repeats it. */
export function redactToken(text: string, token: string | null | undefined): string {
  if (!token) return text;
  return text.split(token).join("[token]");
}
