import { describe, expect, it } from "vitest";
import { cleanAccountId, cleanToken, redactToken } from "./credentials";

describe("cleanToken", () => {
  const token = "1234567.pt.AbCdEfGhIjKlMnOpQrStUvWxYz";

  it("keeps a plain token", () => {
    expect(cleanToken(token)).toBe(token);
  });

  it("removes surrounding spaces, line breaks and quotes", () => {
    expect(cleanToken(`  ${token}\n`)).toBe(token);
    expect(cleanToken(`"${token}"`)).toBe(token);
    expect(cleanToken(`\t'${token}' `)).toBe(token);
  });

  it("removes a Bearer prefix in any case, and an Authorization header name", () => {
    expect(cleanToken(`Bearer ${token}`)).toBe(token);
    expect(cleanToken(`bearer   ${token}`)).toBe(token);
    expect(cleanToken(`Authorization: Bearer ${token}`)).toBe(token);
  });

  it("refuses what cannot be a token", () => {
    expect(cleanToken("")).toBeNull();
    expect(cleanToken("Bearer ")).toBeNull();
    expect(cleanToken("short")).toBeNull();
    expect(cleanToken("two words here and more")).toBeNull();
    expect(cleanToken(42)).toBeNull();
    expect(cleanToken("x".repeat(501))).toBeNull();
  });
});

describe("cleanAccountId", () => {
  it("accepts digits with spaces around or inside", () => {
    expect(cleanAccountId(" 123456 ")).toBe("123456");
    expect(cleanAccountId("123 456")).toBe("123456");
    expect(cleanAccountId(123456)).toBe("123456");
  });

  it("refuses anything else", () => {
    expect(cleanAccountId("abc")).toBeNull();
    expect(cleanAccountId("")).toBeNull();
    expect(cleanAccountId("1234567890123")).toBeNull();
    expect(cleanAccountId(null)).toBeNull();
  });
});

describe("redactToken", () => {
  it("replaces every occurrence", () => {
    expect(redactToken("a tok b tok", "tok")).toBe("a [token] b [token]");
    expect(redactToken("nothing", null)).toBe("nothing");
  });
});
