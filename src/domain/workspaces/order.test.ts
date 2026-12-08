import { describe, expect, it } from "vitest";
import { compareWorkspaces, moved, placeOf } from "./order";

describe("a person's workspace order", () => {
  it("puts placed workspaces first by place, then the rest by name", () => {
    const list = [
      { name: "Zeta", position: null },
      { name: "Beta", position: 2 },
      { name: "Alpha", position: null },
      { name: "Gamma", position: 1 },
    ];
    expect(list.sort(compareWorkspaces).map((w) => w.name)).toEqual(["Gamma", "Beta", "Alpha", "Zeta"]);
  });

  it("is by name when nobody has set an order", () => {
    const list = [{ name: "b", position: null }, { name: "a", position: null }];
    expect(list.sort(compareWorkspaces).map((w) => w.name)).toEqual(["a", "b"]);
  });

  it("reads the place from an embedded row, a one-row list or nothing", () => {
    expect(placeOf({ workspace_position: 3 })).toBe(3);
    expect(placeOf([{ workspace_position: 1 }])).toBe(1);
    expect(placeOf(null)).toBeNull();
    expect(placeOf([])).toBeNull();
    expect(placeOf({ workspace_position: 0 })).toBeNull();
    expect(placeOf({ workspace_position: "2" })).toBeNull();
  });

  it("moves one item and keeps the others in order", () => {
    expect(moved(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
    expect(moved(["a", "b", "c"], 0, 1)).toEqual(["b", "a", "c"]);
    expect(moved(["a", "b", "c"], 0, 9)).toEqual(["b", "c", "a"]);
    expect(moved(["a", "b", "c"], 5, 0)).toEqual(["a", "b", "c"]);
  });
});
