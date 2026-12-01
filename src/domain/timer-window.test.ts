import { describe, expect, it } from "vitest";
import { nextView, pushPair, recentPairs, sizeFor, windowClock, type StoppedRun, type WindowView } from "./timer-window";

const projects = [
  { id: "p1", tasks: [{ id: "t1" }, { id: "t2" }] },
  { id: "p2", tasks: [{ id: "t3" }] },
  { id: "p3", tasks: [{ id: "t4" }] },
];
const e = (projectId: string, taskId: string) => ({ projectId, taskId });

describe("recentPairs", () => {
  it("keeps the first three distinct pairs, newest first", () => {
    const entries = [e("p1", "t1"), e("p1", "t1"), e("p2", "t3"), e("p1", "t2"), e("p3", "t4")];
    expect(recentPairs(entries, projects)).toEqual([e("p1", "t1"), e("p2", "t3"), e("p1", "t2")]);
  });

  it("skips projects the person can no longer log to and tasks the project no longer lists", () => {
    const entries = [e("gone", "t1"), e("p1", "t3"), e("p2", "t3")];
    expect(recentPairs(entries, projects)).toEqual([e("p2", "t3")]);
  });

  it("leaves out the running timer's pair", () => {
    const entries = [e("p1", "t1"), e("p2", "t3")];
    expect(recentPairs(entries, projects, 3, e("p1", "t1"))).toEqual([e("p2", "t3")]);
  });

  it("returns nothing for a person without entries", () => {
    expect(recentPairs([], projects)).toEqual([]);
  });
});

describe("pushPair", () => {
  it("moves a pair to the front without repeating it and keeps three", () => {
    const list = [e("p1", "t1"), e("p2", "t3"), e("p3", "t4")];
    expect(pushPair(list, e("p2", "t3"))).toEqual([e("p2", "t3"), e("p1", "t1"), e("p3", "t4")]);
    expect(pushPair(list, e("p1", "t2"))).toEqual([e("p1", "t2"), e("p1", "t1"), e("p2", "t3")]);
  });
});

const run: StoppedRun = { entryId: "e1", projectId: "p1", taskId: "t1", note: "", minutes: 30, startedAt: "2026-11-30T15:00:00Z",
  entryDate: "2026-11-30", start: 540, memberId: "m1" };

describe("nextView", () => {
  const compact: WindowView = { kind: "compact" };

  it("opens the form from the compact view and collapses back", () => {
    const form = nextView(compact, { type: "edit" });
    expect(form).toEqual({ kind: "form" });
    expect(nextView(form, { type: "collapse" })).toEqual(compact);
  });

  it("asks for a note, then shows the stopped entry", () => {
    const note = nextView(compact, { type: "needsNote" });
    expect(note).toEqual({ kind: "note" });
    expect(nextView(note, { type: "stopped", run })).toEqual({ kind: "stopped", run });
  });

  it("edits the stopped entry and returns to the confirmation on save or collapse", () => {
    const stopped: WindowView = { kind: "stopped", run };
    const entry = nextView(stopped, { type: "editEntry" });
    expect(entry).toEqual({ kind: "entry", run });
    expect(nextView(entry, { type: "collapse" })).toEqual(stopped);
    const saved = { ...run, minutes: 45 };
    expect(nextView(entry, { type: "entrySaved", run: saved })).toEqual({ kind: "stopped", run: saved });
  });

  it("lets the confirmation expire but keeps an open entry form", () => {
    expect(nextView({ kind: "stopped", run }, { type: "expire" })).toEqual(compact);
    expect(nextView({ kind: "entry", run }, { type: "expire" })).toEqual({ kind: "entry", run });
  });

  it("returns to the compact view after Undo", () => {
    expect(nextView({ kind: "stopped", run }, { type: "undone" })).toEqual(compact);
  });

  it("closes a form or note bound to a timer that stopped elsewhere", () => {
    expect(nextView({ kind: "form" }, { type: "timerGone" })).toEqual(compact);
    expect(nextView({ kind: "note" }, { type: "timerGone" })).toEqual(compact);
    expect(nextView({ kind: "stopped", run }, { type: "timerGone" })).toEqual({ kind: "stopped", run });
  });

  it("ignores Edit entry outside the confirmation", () => {
    expect(nextView(compact, { type: "editEntry" })).toEqual(compact);
  });
});

describe("sizeFor", () => {
  it("is 340 by 128 while running and grows for the form", () => {
    expect(sizeFor({ kind: "compact" }, { running: true, pairs: 0, notice: false })).toEqual({ width: 340, height: 128 });
    expect(sizeFor({ kind: "entry", run }, { running: false, pairs: 0, notice: false }).height).toBe(396);
  });

  it("fits the idle view to the number of recent pairs", () => {
    const one = sizeFor({ kind: "compact" }, { running: false, pairs: 1, notice: false }).height;
    const three = sizeFor({ kind: "compact" }, { running: false, pairs: 3, notice: false }).height;
    expect(three - one).toBe(72);
  });
});

describe("windowClock", () => {
  it("always shows hours, minutes and seconds", () => {
    expect(windowClock(4_000)).toBe("0:00:04");
    expect(windowClock(245_000)).toBe("0:04:05");
    expect(windowClock(3_600_000 * 12 + 30 * 60_000)).toBe("12:30:00");
    expect(windowClock(-5)).toBe("0:00:00");
  });
});
