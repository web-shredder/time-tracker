import { describe, expect, it } from "vitest";
import { buildRenewalsReport } from "@/domain/reports/renewals";
import { askInstructions, askTools, type AskData } from "./agents/ask";
import type { AssistantContext } from "./agents/shared";

const ctx = { slug: "e2e", weekStartsOn: 1, workspaceName: "E2E", timezone: "UTC", today: "2026-11-30", weekday: "Monday", notesRequired: true, person: { memberId: "m", name: "A", role: "manager", weeklyCapacityMinutes: 2400 } } as AssistantContext;
const opts = { toolCallId: "1", messages: [] } as never;

describe("contracts_report", () => {
  it("returns the Renewals report from the loader, leaving out figures the caller cannot see", async () => {
    const report = buildRenewalsReport({
      today: "2026-11-30",
      contracts: [{ id: "k1", projectId: "p1", startsOn: "2026-01-01", endsOn: "2026-12-31", renewal: "manual", renewalTermMonths: null, noticeDays: 30, ownerMemberId: null }],
      projects: [{ id: "p1", name: "Search retainer", type: "retainer", clientId: "c1", clientName: "Example Client A", clientLogoUrl: null, archived: false }],
      people: [],
      feeFor: () => null,
      editable: () => true,
    });
    const tools = askTools(ctx, { contracts: async () => ({ ok: true, value: report }) } as unknown as AskData);
    const out = (await tools.contracts_report.execute!({}, opts)) as { groups: { group: string; contracts: Record<string, unknown>[] }[]; link: string };
    expect(out.groups[0].group).toBe("Next 30 days");
    expect(out.groups[0].contracts[0]).toEqual({
      client: "Example Client A",
      project: "Search retainer",
      starts: "2026-01-01",
      ends: "2026-12-31",
      noticeDeadline: "2026-12-01",
      renewal: "By agreement",
      status: "Notice soon",
    });
    expect(out.link).toBe("/w/e2e/reports/renewals");
  });

  it("passes the loader's refusal through", async () => {
    const tools = askTools(ctx, { contracts: async () => ({ ok: false, error: "Only owners, admins and managers can see this report." }) } as unknown as AskData);
    expect(await tools.contracts_report.execute!({}, opts)).toEqual({ error: "Only owners, admins and managers can see this report." });
  });

  it("is named in the instructions", () => {
    expect(askInstructions(ctx)).toContain("contracts_report");
  });
});
