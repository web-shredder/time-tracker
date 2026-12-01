import { describe, expect, it } from "vitest";
import { suggestSlug } from "./slug";

describe("suggestSlug", () => {
  it("turns a name into a slug", () => {
    expect(suggestSlug("Northwind Marketing")).toBe("northwind-marketing");
    expect(suggestSlug("  Smith & Sons, LLC ")).toBe("smith-and-sons-llc");
    expect(suggestSlug("Café Ünïcode")).toBe("cafe-unicode");
    expect(suggestSlug("E2E")).toBe("e2e");
  });

  it("keeps at most 40 characters without a trailing hyphen", () => {
    const slug = suggestSlug(`${"a".repeat(39)} b`);
    expect(slug).toBe("a".repeat(39));
    expect(suggestSlug("x".repeat(60))).toHaveLength(40);
  });
});
