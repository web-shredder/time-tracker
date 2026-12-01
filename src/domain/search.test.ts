import { describe, expect, it } from "vitest";
import { matchScore, matchWords, normalize, rankResults } from "./search";

describe("matchWords", () => {
  it("matches every word in any order across the texts", () => {
    expect(matchWords("retainer acme", "Retainer", "Acme Dental")).toBe(true);
    expect(matchWords("acme retainer", "Retainer", "Acme Dental")).toBe(true);
    expect(matchWords("acme hourly", "Retainer", "Acme Dental")).toBe(false);
  });

  it("ignores case, accents and punctuation", () => {
    expect(normalize("  Café-Olé, Inc. ")).toBe("cafe ole inc");
    expect(matchWords("cafe ole", "Café-Olé")).toBe(true);
  });

  it("finds three letters inside a word", () => {
    expect(matchWords("den", "Retainer", "Acme Dental")).toBe(true);
  });

  it("matches everything for an empty query", () => {
    expect(matchWords("   ", "anything")).toBe(true);
  });
});

describe("matchScore", () => {
  it("ranks an exact name, then a prefix, then word starts, then inside a word", () => {
    const exact = matchScore("acme", "Acme");
    const prefix = matchScore("acme", "Acme Dental");
    const wordStart = matchScore("dental", "Acme Dental");
    const inside = matchScore("ent", "Acme Dental");
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(wordStart);
    expect(wordStart).toBeGreaterThan(inside);
    expect(matchScore("zzz", "Acme")).toBe(0);
  });

  it("ranks a match in the name above a match in the detail", () => {
    expect(matchScore("acme", "Acme Retainer", "")).toBeGreaterThan(matchScore("acme", "Retainer", "Acme"));
  });
});

describe("rankResults", () => {
  const items = [
    { id: "1", kind: "report", label: "Retainers report" },
    { id: "2", kind: "project", label: "Retainer", detail: "Acme" },
    { id: "3", kind: "client", label: "Acme" },
    { id: "4", kind: "project", label: "Retainer", detail: "Birch", archived: true },
    { id: "5", kind: "task", label: "Strategy" },
  ];

  it("drops records that do not match and puts the best match first", () => {
    expect(rankResults("acme", items).map((x) => x.id)).toEqual(["3", "2"]);
  });

  it("puts an active record before an archived one with the same match", () => {
    const ids = rankResults("retainer", items).map((x) => x.id);
    expect(ids.indexOf("2")).toBeLessThan(ids.indexOf("4"));
  });

  it("breaks ties by kind: projects before reports", () => {
    const ids = rankResults("retainer", items).map((x) => x.id);
    expect(ids[0]).toBe("2");
  });

  it("moves a recently opened record ahead of an equal match", () => {
    const tie = [
      { id: "a", kind: "project", label: "Retainer", detail: "Acme" },
      { id: "b", kind: "project", label: "Retainer", detail: "Birch" },
    ];
    expect(rankResults("retainer", tie, ["b"]).map((x) => x.id)).toEqual(["b", "a"]);
  });
});
