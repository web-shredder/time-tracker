// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Entry, Labels } from "@/server/time-types";
import { WeekCalendar } from "./WeekCalendar";

afterEach(cleanup);

const DAYS = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"];
const LABELS: Labels = { projects: { p: { name: "SEO retainer", clientName: "Northwind", color: 1 } }, tasks: { t: "Content writing" } };

function entry(id: string, minutes: number, start: number | null): Entry {
  return { id, memberId: "m", projectId: "p", taskId: "t", entryDate: "2026-11-30", minutes, note: "", start, end: start === null ? null : start + Math.min(minutes, 1440 - start) };
}

function draw(entries: Entry[]) {
  const onOpen = vi.fn();
  const onChange = vi.fn();
  render(
    <WeekCalendar
      days={DAYS}
      today="2026-11-30"
      nowMinutes={600}
      selected="2026-11-30"
      entries={entries}
      labels={LABELS}
      capacities={[480, 480, 480, 480, 480, 0, 0]}
      totals={{}}
      onSelectDay={() => {}}
      onCreate={() => {}}
      onOpen={onOpen}
      onChange={onChange}
    />,
  );
  return { onOpen, onChange };
}

describe("WeekCalendar entries over 24 hours", () => {
  it("draws an imported 30 hour entry in the No start row with its full duration, even when it has times", () => {
    draw([entry("long", 1800, 0)]);
    const chip = screen.getByRole("button", { name: /over 24 hours/ });
    expect(chip.getAttribute("aria-label")).toContain("30:00, no start time");
    expect(chip.textContent).toContain("30:00");
  });

  it("opens the entry on a click and never starts a drag", () => {
    const { onOpen, onChange } = draw([entry("long", 1800, null)]);
    const chip = screen.getByRole("button", { name: /over 24 hours/ });
    fireEvent.pointerDown(chip, { button: 0, pointerId: 1, pointerType: "mouse", clientX: 10, clientY: 10 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 60, clientY: 90 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 60, clientY: 90 });
    expect(onChange).not.toHaveBeenCalled();
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("keeps an entry of 24 hours or less in the hour grid", () => {
    draw([entry("day", 60, 540)]);
    expect(screen.getByRole("button", { name: /9:00 AM to 10:00 AM/ })).toBeTruthy();
  });
});
