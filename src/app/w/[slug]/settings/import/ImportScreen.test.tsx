// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/ui/Toast";

vi.mock("@/server/workspace", () => ({
  startImportRun: vi.fn(async () => ({ ok: true, runId: "6f1c2d3e-4a5b-4c6d-8e7f-901234567890" })),
  runHarvestImport: vi.fn(() => new Promise(() => {})),
}));
vi.mock("@/server/table-prefs", () => ({ saveTableWidths: vi.fn() }));
vi.mock("next/link", () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));

const { ImportScreen } = await import("./ImportScreen");

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ImportScreen progress", () => {
  it("shows the current phase and its counts while a check runs", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        run: { status: "running", dry_run: true, phase_kind: "write", phase: "time_entries", step: 17, steps: 20, records: null, inserted: 4180, updated: 0, skipped: 30 },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(
      <ToastProvider>
        <ImportScreen slug="e2e" />
      </ToastProvider>,
    );
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Harvest account ID"), "123456");
    await user.type(screen.getByLabelText("Personal access token"), "test-token-not-real");
    await user.click(screen.getByRole("button", { name: "Check" }));
    expect(await screen.findByText("Step 17 of 20. Time entries: 4,180 new, 0 updated, 30 skipped.", {}, { timeout: 3000 })).toBeTruthy();
    expect(String(fetchMock.mock.calls[0]?.[0 as never])).toBe("/api/w/e2e/import-runs/6f1c2d3e-4a5b-4c6d-8e7f-901234567890");
  });
});
