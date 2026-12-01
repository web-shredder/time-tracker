// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DraftRow, Proposal } from "@/domain/assistant/resolve";

vi.mock("@/server/calendar/actions", () => ({ logCalendarEvents: vi.fn() }));
vi.mock("@/server/entries", () => ({ copyEntries: vi.fn(), deleteEntry: vi.fn(), listEntries: vi.fn(), saveEntry: vi.fn() }));
vi.mock("@/server/reports/actions", () => ({ entryForEdit: vi.fn() }));
let proposals: Record<string, Proposal> = {};
vi.mock("./AssistantProvider", () => ({ useAssistant: () => ({ proposals, claimed: new Set(["call-1"]) }) }));

const { ProposalCard } = await import("./ProposalCard");

afterEach(() => {
  cleanup();
  proposals = {};
});

const row = (over: Partial<DraftRow> = {}): DraftRow => ({
  date: "2026-12-01",
  projectId: "p1",
  projectName: "Search retainer",
  clientName: "Example Client A",
  clientLogoUrl: null,
  color: 1,
  taskId: "t1",
  taskName: "Strategy",
  minutes: 60,
  note: "Call notes",
  ...over,
});

const part = { type: "tool-propose_entries", toolCallId: "call-1", state: "output-available", input: {}, output: { status: "done", summary: "" } } as never;

describe("ProposalCard Asana task", () => {
  it("shows an attached Asana task as a secondary line under the row", () => {
    proposals = { "call-1": { kind: "create", timeOff: false, rows: [row({ asana: { gid: "1205", name: "Write the brief" } }), row({ note: "Other" })] } };
    render(<ProposalCard part={part} />);
    expect(screen.getByRole("img", { name: "Asana task" })).toBeTruthy();
    expect(screen.getByText("Write the brief")).toBeTruthy();
    expect(screen.getAllByRole("img", { name: "Asana task" })).toHaveLength(1);
  });
});
