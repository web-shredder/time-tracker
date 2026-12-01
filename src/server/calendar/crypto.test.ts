import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decryptToken, encryptToken, readTokenKey } from "./crypto";

const key = randomBytes(32);

describe("token encryption", () => {
  it("round-trips a token bound to one member", () => {
    const blob = encryptToken("1//refresh-token-value", key, "member-1");
    expect(blob.startsWith("v1.")).toBe(true);
    expect(blob).not.toContain("refresh-token-value");
    expect(decryptToken(blob, key, "member-1")).toBe("1//refresh-token-value");
  });

  it("uses a new IV each time", () => {
    expect(encryptToken("same", key, "m")).not.toBe(encryptToken("same", key, "m"));
  });

  it("refuses a ciphertext moved to another member's row", () => {
    const blob = encryptToken("secret", key, "member-1");
    expect(() => decryptToken(blob, key, "member-2")).toThrow();
  });

  it("detects tampering with the ciphertext, the tag or the IV", () => {
    const blob = encryptToken("secret value", key, "m");
    const [v, iv, ct, tag] = blob.split(".");
    const flip = (s: string) => {
      const b = Buffer.from(s, "base64url");
      b[0] ^= 1;
      return b.toString("base64url");
    };
    expect(() => decryptToken([v, iv, flip(ct), tag].join("."), key, "m")).toThrow();
    expect(() => decryptToken([v, iv, ct, flip(tag)].join("."), key, "m")).toThrow();
    expect(() => decryptToken([v, flip(iv), ct, tag].join("."), key, "m")).toThrow();
    expect(() => decryptToken("v2." + [iv, ct, tag].join("."), key, "m")).toThrow();
    expect(() => decryptToken("garbage", key, "m")).toThrow();
  });

  it("refuses the wrong key", () => {
    const blob = encryptToken("secret", key, "m");
    expect(() => decryptToken(blob, randomBytes(32), "m")).toThrow();
  });
});

describe("readTokenKey", () => {
  it("reads 32 bytes of base64", () => {
    expect(readTokenKey({ CALENDAR_TOKEN_KEY: key.toString("base64") })?.equals(key)).toBe(true);
  });
  it("returns null when the key is missing or not 32 bytes", () => {
    expect(readTokenKey({})).toBeNull();
    expect(readTokenKey({ CALENDAR_TOKEN_KEY: randomBytes(16).toString("base64") })).toBeNull();
    expect(readTokenKey({ CALENDAR_TOKEN_KEY: "not base64 !!" })).toBeNull();
  });
});
