// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

let linked = true;
vi.mock("next/navigation", () => ({ useParams: () => ({ slug: "example" }) }));
vi.mock("@/server/asana/actions", () => ({
  loadAsanaTasks: vi.fn(async () => ({
    ok: true,
    linked,
    tasks: linked ? [{ gid: "9001", name: "Draft the brief", sectionName: null, dueOn: null, assigneeEmail: null, completed: false, permalinkUrl: null }] : [],
  })),
  resolveAsanaTaskUrl: vi.fn(),
}));

const { AsanaTaskPicker } = await import("./AsanaTaskPicker");

afterEach(() => {
  cleanup();
  linked = true;
});

const noop = () => {};

describe("AsanaTaskPicker in the timer's top bar", () => {
  it("shows only a mark button that opens the picker in a popover", async () => {
    render(<AsanaTaskPicker bar compact projectId="p1" value={null} onChange={noop} note="" onNote={noop} />);
    const button = await screen.findByRole("button", { name: "Choose an Asana task" });
    expect(screen.queryByRole("combobox", { name: "Asana task" })).toBeNull();
    fireEvent.click(button);
    expect(await screen.findByRole("combobox", { name: "Asana task" })).toBeTruthy();
  });

  it("names the chosen task on the mark", async () => {
    render(<AsanaTaskPicker bar compact projectId="p1" value={{ gid: "9001", name: "Draft the brief" }} onChange={noop} note="" onNote={noop} />);
    expect(await screen.findByRole("button", { name: "Asana task: Draft the brief" })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Asana task" })).toBeNull();
  });

  it("shows nothing for a project without an Asana link", async () => {
    linked = false;
    const { container } = render(<AsanaTaskPicker bar compact projectId="p2" value={null} onChange={noop} note="" onNote={noop} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(container.textContent).toBe("");
    expect(screen.queryByRole("button")).toBeNull();
  });
});
