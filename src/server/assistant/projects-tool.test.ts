// The Ask agent's projects_report tool: the Projects report through the same loader as the screen,
// with fees and margin left out where the loader withholds them, and a mock-model run that calls it.
import { readUIMessageStream, simulateReadableStream, type UIMessageChunk } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import type { AssistantMessage } from "../../domain/assistant/messages";
import { buildProjectsReport, type ProjectBudgetSql } from "../../domain/reports/projects";
import { askInstructions, askTools, type AskData } from "./agents/ask";
import type { LogData } from "./agents/log";
import type { AssistantContext } from "./agents/shared";
import { runAssistant } from "./run";

const OPTS = { toolCallId: "t", messages: [] } as never;
const GROUP = "55555555-5555-4555-8555-555555555555";

const ctx = (role: string): AssistantContext =>
  ({
    slug: "e2e",
    workspaceName: "Example Workspace",
    timezone: "UTC",
    today: "2026-11-20",
    weekday: "Friday",
    weekStartsOn: 1,
    notesRequired: false,
    person: { memberId: "m", name: "Example Owner", role, weeklyCapacityMinutes: 2400 },
    screen: { label: "Reports" },
  }) as AssistantContext;

const row = (over: Partial<ProjectBudgetSql>, cost: boolean): ProjectBudgetSql => ({
  project_id: "p1",
  project_name: "Website redesign",
  project_type: "fixed_fee",
  client_id: "c1",
  client_name: "Example Client A",
  budget_minutes: 6000,
  budget_minutes_source: "estimated",
  budget_cents: 1_200_000,
  starts_on: "2026-10-01",
  ends_on: "2026-12-31",
  minutes: 6600,
  billable_minutes: 6000,
  minutes_last_28: 1200,
  first_entry_on: "2026-10-02",
  last_entry_on: "2026-11-19",
  months: [{ month: "2026-10-01", minutes: 6600, billable_minutes: 6000, billable_cent_minutes: 0, cost_cent_minutes: cost ? 6600 * 6000 : null, billed_cents: null }],
  ...over,
});

function data(cost: boolean, calls: string[][] = []): AskData {
  return {
    projects: async (groupIds: string[]) => {
      calls.push(groupIds);
      return { ok: true, value: buildProjectsReport([row({}, cost)], "2026-11-20", new Set(), [], cost) };
    },
  } as unknown as AskData;
}

describe("projects_report", () => {
  it("returns hours to date against the budget, the status in words and the fee figures, with margin for an owner", async () => {
    const calls: string[][] = [];
    const tools = askTools(ctx("owner"), data(true, calls));
    const input = tools.projects_report.inputSchema as unknown as { parse: (v: unknown) => Record<string, unknown> };
    const out = (await tools.projects_report.execute!(input.parse({ projectGroupIds: [GROUP] }) as never, OPTS)) as {
      hoursAre: string;
      projects: Record<string, unknown>[];
      link: string;
    };
    expect(calls).toEqual([[GROUP]]);
    expect(out.hoursAre).toMatch(/^to date/);
    expect(out.projects[0]).toMatchObject({
      client: "Example Client A",
      project: "Website redesign",
      type: "Fixed fee",
      status: "Over budget",
      usedHours: "110.00",
      budgetHours: "100.00",
      budgetIsEstimate: true,
      totalFee: "$12,000",
      feeSource: "total fee",
      feePerHourWorked: "$109",
      // $12,000 less 110 hours at $60.
      margin: "$5,400",
    });
    expect(out.link).toBe("/w/e2e/reports/projects");
  });

  it("leaves margin out for an admin or manager, whose loader returns no cost", async () => {
    const tools = askTools(ctx("admin"), data(false));
    const out = (await tools.projects_report.execute!({} as never, OPTS)) as { projects: Record<string, unknown>[] };
    expect(out.projects[0]).not.toHaveProperty("margin");
    expect(out.projects[0]).not.toHaveProperty("cost");
    expect(out.projects[0].feePerHourWorked).toBe("$109");
  });

  it("passes a member's refusal through", async () => {
    const tools = askTools(ctx("member"), { projects: async () => ({ ok: false, error: "Only owners, admins and managers can see this report." }) } as unknown as AskData);
    expect(await tools.projects_report.execute!({} as never, OPTS)).toEqual({ error: "Only owners, admins and managers can see this report." });
  });

  it("is named in the instructions, with hours to date", () => {
    expect(askInstructions(ctx("owner"))).toContain("projects_report. Its hours are to date");
  });

  it("is called by a mock model answering a question about projects over budget", async () => {
    const calls: string[][] = [];
    const usage = {
      inputTokens: { total: 100, noCache: 100, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: 20, text: 20, reasoning: undefined },
    };
    let n = 0;
    let toolResult = "";
    const model = new MockLanguageModelV4({
      doStream: async (options) => {
        n += 1;
        if (n === 2) toolResult = JSON.stringify(options.prompt.at(-1));
        const chunks: object[] =
          n === 1
            ? [
                { type: "tool-call", toolCallId: "c1", toolName: "projects_report", input: JSON.stringify({}) },
                { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage },
              ]
            : [
                { type: "text-start", id: "t" },
                { type: "text-delta", id: "t", delta: "Website redesign is over budget: 110 of 100 hours to date." },
                { type: "text-end", id: "t" },
                { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage },
              ];
        return { stream: simulateReadableStream({ chunks }) } as never;
      },
    });
    const noRouter = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("rules route this");
      },
    });
    const response = await runAssistant({
      ctx: ctx("admin"),
      messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "Which projects are over budget?" }] }],
      models: { agent: model, agentId: "anthropic/claude-sonnet-5.5", router: noRouter, routerId: "anthropic/claude-haiku-5.5" },
      logData: {} as LogData,
      askData: data(false, calls),
      budgetCents: 500,
      recordUsage: async () => {},
    });
    const chunks: UIMessageChunk[] = (await response.text())
      .split("\n")
      .filter((l) => l.startsWith("data: ") && l !== "data: [DONE]")
      .map((l) => JSON.parse(l.slice(6)));
    let message: AssistantMessage | undefined;
    for await (const m of readUIMessageStream<AssistantMessage>({ stream: simulateReadableStream({ chunks, initialDelayInMs: null, chunkDelayInMs: null }) })) message = m;
    expect(message?.metadata?.agent).toBe("ask");
    expect(calls).toEqual([[]]);
    // The tool result the model read says Over budget and carries no margin for an admin.
    expect(toolResult).toContain("Over budget");
    expect(toolResult).not.toContain("margin");
  });
});
