import { describe, expect, it } from "vitest";
import { safeNext } from "./safe-next";

describe("safeNext", () => {
  it("keeps same-origin paths", () => {
    expect(safeNext("/w/acme/time")).toBe("/w/acme/time");
    expect(safeNext("/start?x=1#top")).toBe("/start?x=1#top");
    expect(safeNext("/")).toBe("/");
  });

  it("refuses anything that could leave the website", () => {
    for (const bad of [
      null,
      undefined,
      "",
      "w/acme",
      "//evil.example.com",
      "/\\evil.example.com",
      "/\\/evil.example.com",
      "https://evil.example.com",
      "javascript:alert(1)",
      "/\t/evil.example.com",
      "/\n/evil.example.com",
      " /w/acme",
    ]) {
      expect(safeNext(bad)).toBeNull();
    }
  });
});
