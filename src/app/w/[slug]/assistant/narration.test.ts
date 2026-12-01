import { describe, expect, it } from "vitest";
import { narrationParts } from "./narration";

describe("narrationParts", () => {
  it("hides text that announces a read in the same step, and keeps the answer after it", () => {
    const parts = [
      { type: "step-start" },
      { type: "text", text: "I'll look up the projects first." },
      { type: "tool-list_projects" },
      { type: "step-start" },
      { type: "text", text: "You logged 33.25 hours last week." },
    ];
    expect([...narrationParts(parts)]).toEqual([1]);
  });

  it("keeps an answer written before a proposal or a timer call", () => {
    const parts = [
      { type: "step-start" },
      { type: "text", text: "You logged 6 hours yesterday." },
      { type: "tool-propose_entries" },
      { type: "step-start" },
      { type: "text", text: "Timer question answered." },
      { type: "tool-start_timer" },
    ];
    expect(narrationParts(parts).size).toBe(0);
  });

  it("does not reach across steps", () => {
    const parts = [{ type: "text", text: "Answer." }, { type: "step-start" }, { type: "tool-find_entries" }];
    expect(narrationParts(parts).size).toBe(0);
  });
});
