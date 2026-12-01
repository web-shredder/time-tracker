import { describe, expect, it } from "vitest";
import { layoutDay } from "./layout";

const e = (id: string, start: number | null, end: number | null) => ({ id, start, end });

describe("layoutDay", () => {
  it("gives two overlapping entries columns 0 and 1 of 2, and a later entry column 0 of 1", () => {
    const { timed, untimed } = layoutDay([e("a", 540, 600), e("b", 570, 630), e("c", 700, 760)]);
    expect(untimed).toEqual([]);
    const by = Object.fromEntries(timed.map((p) => [p.entry.id, p]));
    expect([by.a.column, by.a.columns]).toEqual([0, 2]);
    expect([by.b.column, by.b.columns]).toEqual([1, 2]);
    expect([by.c.column, by.c.columns]).toEqual([0, 1]);
  });

  it("puts entries without times in the untimed stack", () => {
    const { timed, untimed } = layoutDay([e("a", null, null), e("b", 600, 660)]);
    expect(untimed.map((x) => x.id)).toEqual(["a"]);
    expect(timed.map((x) => x.entry.id)).toEqual(["b"]);
  });

  it("treats touching entries as not overlapping", () => {
    const { timed } = layoutDay([e("a", 540, 600), e("b", 600, 660)]);
    expect(timed.every((p) => p.columns === 1 && p.column === 0)).toBe(true);
  });

  it("reuses a free column inside a chain of overlaps", () => {
    // a overlaps b, b overlaps c, a ends before c starts: c takes column 0 again.
    const { timed } = layoutDay([e("a", 540, 600), e("b", 560, 700), e("c", 610, 650)]);
    const by = Object.fromEntries(timed.map((p) => [p.entry.id, p]));
    expect(by.a.column).toBe(0);
    expect(by.b.column).toBe(1);
    expect(by.c.column).toBe(0);
    expect(timed.every((p) => p.columns === 2)).toBe(true);
  });

  it("gives three entries at the same time three columns", () => {
    const { timed } = layoutDay([e("a", 600, 660), e("b", 600, 660), e("c", 600, 660)]);
    expect(timed.map((p) => p.column).sort()).toEqual([0, 1, 2]);
    expect(timed.every((p) => p.columns === 3)).toBe(true);
  });

  it("draws a short entry one slot tall and lays out collisions by the drawn height", () => {
    // a is 5 minutes from 12:50; b starts at 12:58. Drawn 15 minutes tall, a reaches 13:05 and collides with b.
    const { timed } = layoutDay([e("a", 770, 775), e("b", 778, 838)], { minMinutes: 15 });
    const by = Object.fromEntries(timed.map((p) => [p.entry.id, p]));
    expect([by.a.end, by.a.drawnEnd]).toEqual([775, 785]);
    expect([by.a.column, by.b.column]).toEqual([0, 1]);
    expect(timed.every((p) => p.columns === 2)).toBe(true);
  });

  it("keeps an entry that is already one slot tall at its real end", () => {
    const { timed } = layoutDay([e("a", 600, 615), e("b", 615, 630)], { minMinutes: 15 });
    expect(timed.map((p) => p.drawnEnd)).toEqual([615, 630]);
    expect(timed.every((p) => p.columns === 1)).toBe(true);
  });
});
