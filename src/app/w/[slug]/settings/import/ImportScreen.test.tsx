// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/ui/Toast";
import type { ImportPageData } from "./types";

const actions = vi.hoisted(() => ({
  checkHarvestConnection: vi.fn(),
  previewHarvestImport: vi.fn(),
  startHarvestImport: vi.fn(),
  runHarvestImport: vi.fn(),
  applyTaskMapping: vi.fn(),
  undoTaskMapping: vi.fn(),
  dismissTaskMapping: vi.fn(),
}));
vi.mock("@/server/harvest-import", () => actions);
vi.mock("@/server/tasks", () => ({ chooseTaskTemplate: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));

const { ImportScreen } = await import("./ImportScreen");

const empty: ImportPageData = {
  latest: null,
  lastFinished: null,
  imported: false,
  tasks: {
    rows: [],
    standard: { client: [], internal: [], time_off: [] },
    groups: { client: [], internal: [], time_off: [] },
    mapping: null,
    template: "search-and-content",
    canSwapTemplate: true,
  },
  next: { invited: [], placeholders: 0, retainersWithoutFee: 0, clientsWithoutWebsite: 0, roles: { owner: 1, admin: 0, manager: 0, member: 0 } },
};

const renderScreen = (data: ImportPageData = empty) =>
  render(
    <ToastProvider>
      <ImportScreen slug="e2e" pendingDeletion={false} data={data} />
    </ToastProvider>,
  );

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("ImportScreen", () => {
  it("links to the Harvest page where tokens are created", () => {
    renderScreen();
    expect(screen.getByRole("link", { name: "Harvest Developers page" }).getAttribute("href")).toBe("https://id.getharvest.com/developers");
  });

  it("says what a token without administrator access would leave out, and offers no preview", async () => {
    actions.checkHarvestConnection.mockResolvedValue({
      ok: true,
      accountId: "123456",
      connection: { companyName: null, personName: "Blair Example", personEmail: "blair@example.com", isAdmin: false },
    });
    renderScreen();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Account ID"), "123456");
    await user.type(screen.getByLabelText("Personal access token"), "Bearer test-token-not-real");
    await user.click(screen.getByRole("button", { name: "Check connection" }));
    expect(await screen.findByText("Blair Example is not a Harvest administrator")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Preview import" })).toBeNull();
    // The token is sent as typed; the server cleans it.
    expect(actions.checkHarvestConnection).toHaveBeenCalledWith("e2e", { accountId: "123456", token: "Bearer test-token-not-real" });
  });

  it("shows a running import's progress after a reload", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          run: {
            id: "6f1c2d3e-4a5b-4c6d-8e7f-901234567890",
            state: "running",
            status: "running",
            dry_run: false,
            phase_kind: "write",
            phase: "time_entries",
            step: 17,
            steps: 21,
            records: null,
            inserted: 4180,
            updated: 0,
            skipped: 30,
            started_at: new Date().toISOString(),
            finished_at: null,
            error: null,
            summary: null,
          },
        }),
      ),
    );
    renderScreen({
      ...empty,
      latest: {
        id: "6f1c2d3e-4a5b-4c6d-8e7f-901234567890",
        state: "running",
        status: "running",
        dry_run: false,
        phase_kind: null,
        phase: null,
        step: 0,
        steps: 0,
        records: null,
        inserted: null,
        updated: null,
        skipped: null,
        startedAt: new Date().toISOString(),
        finishedAt: null,
        error: null,
        summary: null,
      },
    });
    expect(await screen.findByText("Step 17 of 21. Time entries: 4,180 new, 0 updated, 30 skipped.", {}, { timeout: 3000 })).toBeTruthy();
  });
});
