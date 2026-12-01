import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

// Google tokens are encrypted by the app before they reach the database: AES-256-GCM with a
// 32-byte key from CALENDAR_TOKEN_KEY, a random 12-byte IV per value, and the member id as
// additional data, so a ciphertext copied to another person's row does not decrypt.
// Format: v1.<iv>.<ciphertext>.<tag>, each part base64url.

const VERSION = "v1";

/** The 32-byte key from CALENDAR_TOKEN_KEY (base64), or null when it is missing or the wrong size. */
export function readTokenKey(env: Record<string, string | undefined> = process.env): Buffer | null {
  const raw = env.CALENDAR_TOKEN_KEY?.trim();
  if (!raw || !/^[A-Za-z0-9+/=_-]+$/.test(raw)) return null;
  const key = Buffer.from(raw, "base64");
  return key.length === 32 ? key : null;
}

/** A separate key for one use (state signing, the OAuth cookie), derived from the token key. */
export function subKey(key: Buffer, label: string): Buffer {
  return Buffer.from(hkdfSync("sha256", key, Buffer.alloc(0), `calendar:${label}`, 32));
}

export function encryptToken(plain: string, key: Buffer, aad: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [VERSION, iv.toString("base64url"), ct.toString("base64url"), cipher.getAuthTag().toString("base64url")].join(".");
}

/** Decrypts a value from encryptToken. Throws when it was changed, or the key or member differs. */
export function decryptToken(blob: string, key: Buffer, aad: string): string {
  const parts = typeof blob === "string" ? blob.split(".") : [];
  if (parts.length !== 4 || parts[0] !== VERSION) throw new Error("Unreadable token.");
  const [, iv, ct, tag] = parts.map((p) => Buffer.from(p, "base64url"));
  if (iv.length !== 12 || tag.length !== 16) throw new Error("Unreadable token.");
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
}
