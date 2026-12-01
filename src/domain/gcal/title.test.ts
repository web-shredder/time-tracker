import { describe, expect, it } from "vitest";
import { normalizeTitle } from "./title";

describe("normalizeTitle", () => {
  it.each([
    ["Example Client A weekly sync", "example client a weekly sync"],
    ["  Example   Client A\tweekly sync  ", "example client a weekly sync"],
    ["EXAMPLE CLIENT A WEEKLY SYNC", "example client a weekly sync"],
    ["Re: Example kickoff", "example kickoff"],
    ["RE: Fwd: FW: Example kickoff", "example kickoff"],
    ["Example standup (2)", "example standup"],
    ["Example standup #14", "example standup"],
    ["Example standup - week 3", "example standup"],
    ["Example standup – Week 12", "example standup"],
    ["Example standup: week 3", "example standup"],
    ["Example review 11/30", "example review"],
    ["Example review 11/30/2026", "example review"],
    ["Example review 2026-11-30", "example review"],
    ["Example review - Nov 30", "example review"],
    ["Example review, November 30, 2026", "example review"],
    ["Example review | Dec 1", "example review"],
    ["Example review 10am", "example review"],
    ["Example review 10:30 AM", "example review"],
    ["Example review 3pm - 4pm", "example review"],
    ["Example review (Nov 30) #2", "example review"],
    ["🚀 Example launch sync 🎉", "example launch sync"],
    ["Example 1:1 ☕️", "example 1:1"],
    ["Q4 planning", "q4 planning"],
    ["Example sprint 3 retro", "example sprint 3 retro"],
  ])("%s -> %s", (input, expected) => {
    expect(normalizeTitle(input)).toBe(expected);
  });

  it("gives the same value for titles that differ only by a counter or a date", () => {
    expect(normalizeTitle("Example Client A sync (3)")).toBe(normalizeTitle("example client a sync - 12/1"));
  });

  it("keeps a title that is only a date or counter instead of returning nothing", () => {
    expect(normalizeTitle("11/30")).toBe("11/30");
    expect(normalizeTitle("#14")).toBe("#14");
  });

  it("returns an empty string for an empty or emoji-only title", () => {
    expect(normalizeTitle("")).toBe("");
    expect(normalizeTitle("   ")).toBe("");
    expect(normalizeTitle("🎉")).toBe("");
  });

  it("caps the length so a huge title cannot become a huge key", () => {
    expect(normalizeTitle("a".repeat(1000)).length).toBe(200);
  });
});
