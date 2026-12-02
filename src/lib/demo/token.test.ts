import { describe, expect, it } from "vitest";
import { demoCookieValue, demoHeaderValue, demoPathSlug, readDemoCookie, readDemoHeader } from "./token";

const SECRET = "test-secret-key";

describe("public demo tokens", () => {
  it("reads back a cookie it signed, until it expires", () => {
    const now = Date.UTC(2026, 11, 1);
    const value = demoCookieValue("demo", now, SECRET)!;
    expect(readDemoCookie(value, now + 1000, SECRET)).toBe("demo");
    expect(readDemoCookie(value, now + 8 * 24 * 3600 * 1000, SECRET)).toBeNull();
  });

  it("refuses a changed slug, expiry or signature, and another key", () => {
    const now = Date.UTC(2026, 11, 1);
    const value = demoCookieValue("demo", now, SECRET)!;
    const [v, , exp, sig] = value.split(".");
    expect(readDemoCookie(`${v}.another-workspace.${exp}.${sig}`, now, SECRET)).toBeNull();
    expect(readDemoCookie(`${v}.demo.${Number(exp) + 999999}.${sig}`, now, SECRET)).toBeNull();
    expect(readDemoCookie(`${value}x`, now, SECRET)).toBeNull();
    expect(readDemoCookie(value, now, "another-key")).toBeNull();
    expect(readDemoCookie(value, now, "")).toBeNull();
  });

  it("signs the header the proxy adds, so a browser cannot forge it", () => {
    const value = demoHeaderValue("demo", SECRET)!;
    expect(readDemoHeader(value, SECRET)).toBe("demo");
    expect(readDemoHeader("demo.forged", SECRET)).toBeNull();
    expect(readDemoHeader(value.replace(/^demo/, "e2e"), SECRET)).toBeNull();
    expect(readDemoHeader(value, "another-key")).toBeNull();
  });

  it("covers only a workspace's pages and its routes", () => {
    expect(demoPathSlug("/w/demo/time")).toBe("demo");
    expect(demoPathSlug("/w/demo")).toBe("demo");
    expect(demoPathSlug("/api/w/demo/assistant")).toBe("demo");
    expect(demoPathSlug("/account")).toBeNull();
    expect(demoPathSlug("/install")).toBeNull();
    expect(demoPathSlug("/api/v2/users/me")).toBeNull();
    expect(demoPathSlug("/timer-window/demo")).toBeNull();
  });
});
