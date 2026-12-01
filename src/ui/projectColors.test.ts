import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assignProjectColors, projectColorIndex } from "./projectColors";

describe("projectColorIndex", () => {
  it("returns the same index for the same id", () => {
    const id = "4f2a8c1e-3b7d-4e9a-a1c2-0d5e6f7a8b9c";
    expect(projectColorIndex(id)).toBe(projectColorIndex(id));
  });

  it("stays between 1 and 10 and uses most colors across many ids", () => {
    const seen = new Set<number>();
    for (let i = 0; i < 200; i++) {
      const n = projectColorIndex(`project-${i}`);
      expect(n).toBeGreaterThanOrEqual(1);
      expect(n).toBeLessThanOrEqual(10);
      seen.add(n);
    }
    expect(seen.size).toBe(10);
  });
});

describe("assignProjectColors", () => {
  const ids = Array.from({ length: 12 }, (_, i) => `p-${i}`);

  it("gives the first ten projects ten different colors", () => {
    const colors = assignProjectColors(ids.slice(0, 10));
    expect(new Set(colors.values()).size).toBe(10);
  });

  it("keeps older projects' colors when a newer one is added", () => {
    const before = assignProjectColors(ids.slice(0, 5));
    const after = assignProjectColors(ids.slice(0, 6));
    for (const id of ids.slice(0, 5)) expect(after.get(id)).toBe(before.get(id));
  });

  it("assigns the palette in order, light tints first, then starts again", () => {
    const colors = assignProjectColors(ids);
    expect(ids.map((id) => colors.get(id))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 1, 2]);
  });
});

// Every project color's text keeps 4.5:1 on its fill in the light theme and both dark blocks.
describe("project color tokens", () => {
  const css = readFileSync(join(__dirname, "tokens.css"), "utf8");

  function lum(hex: string): number {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const [r, g, b] = c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  function ratio(a: string, b: string): number {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  }
  function blocks(): Record<string, string>[] {
    const out: Record<string, string>[] = [];
    let current: Record<string, string> | null = null;
    for (const m of css.matchAll(/--project-(\d+)-(fill|text): (#[0-9a-f]{6})/g)) {
      if (m[1] === "1" && m[2] === "fill") {
        current = {};
        out.push(current);
      }
      current![`${m[1]}-${m[2]}`] = m[3];
    }
    return out;
  }

  it("defines ten colors in the light block and in both dark blocks", () => {
    const all = blocks();
    expect(all).toHaveLength(3);
    for (const b of all) expect(Object.keys(b)).toHaveLength(20);
  });

  it("keeps 4.5:1 text contrast on every fill", () => {
    for (const b of blocks()) {
      for (let n = 1; n <= 10; n++) {
        expect(ratio(b[`${n}-fill`], b[`${n}-text`]), `color ${n}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("gives the first six light colors warm black text", () => {
    const light = blocks()[0];
    for (let n = 1; n <= 6; n++) expect(light[`${n}-text`]).toBe("#1f201b");
  });
});
