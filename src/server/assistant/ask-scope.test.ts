// The Ask agent's scope: person-based reads take scope "me" or "workspace", "me" by default, so a
// first-person question reads only the person asking, and every such result says its scope.
// Mock models only; the real-model check is in the task report.
import { readUIMessageStream, simulateReadableStream, type UIMessageChunk } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import type { CapacityReport } from "../../domain/reports/capacity";
import type { EntryFilter } from "../../domain/reports/filter";
import type { AssistantMessage } from "../../domain/assistant/messages";
import { askInstructions, askTools, type AskData } from "./agents/ask";
import type { LogData } from "./agents/log";
import type { AssistantContext } from "./agents/shared";
import { runAssistant } from "./run";

const OPTS = { toolCallId: "t", messages: [] } as never;
const ME = "33333333-3333-4333-8333-333333333333";
const OTHER = "44444444-4444-4444-8444-444444444444";

const ctx: AssistantContext = {
  slug: "e2e",
  workspaceName: "Example Workspace",
  timezone: "America/Chicago",
  today: "2026-11-30",
  weekday: "Monday",
  weekStartsOn: 1,
  notesRequired: false,
  person: { memberId: ME, name: "Example Owner", role: "owner", weeklyCapacityMinutes: 2400 },
  screen: { label: "Time" },
};

const figures = (minutes: number) => ({
  baseMinutes: 2400,
  holidayMinutes: 0,
  timeOffMinutes: 0,
  availableMinutes: 2400,
  loggedMinutes: minutes,
  billableMinutes: minutes,
  utilization: minutes / 2400,
  filters: { logged: { from: "2026-11-23", to: "2026-11-29" }, billable: { from: "2026-11-23", to: "2026-11-29" }, timeOff: { from: "2026-11-23", to: "2026-11-29" } },
});
const person = (memberId: string, name: string, minutes: number) => ({ memberId, name, archived: false, weeklyCapacityMinutes: 2400, tracksTime: true, cells: [], total: figures(minutes) });
const capacity: CapacityReport = {
  from: "2026-11-23",
  to: "2026-11-29",
  period: "week",
  today: "2026-11-30",
  periods: [],
  people: [person(ME, "Example Owner", 1200), person(OTHER, "Example Colleague", 2100)],
  totals: { cells: [], total: figures(3300) },
  soldVsDeliverable: null,
};

function recordingData() {
  const filters: EntryFilter[] = [];
  const data = {
    options: async () => ({ ok: true, value: { clients: [], projects: [], tasks: [], people: [{ id: ME, name: "Example Owner" }, { id: OTHER, name: "Example Colleague" }] } }),
    timeGroups: async (filter: EntryFilter) => {
      filters.push(filter);
      return { ok: true, value: { groupBy: "project", thenBy: null, groups: [], totals: { minutes: 600, billableMinutes: 600, billableAmountCents: null, filter } } };
    },
    capacity: async () => ({ ok: true, value: capacity }),
  } as unknown as AskData;
  return { data, filters };
}

describe("Ask scope", () => {
  it("reads only the person asking when the scope is left out or is me", async () => {
    const { data, filters } = recordingData();
    const tools = askTools(ctx, data);
    const input = tools.time_summary.inputSchema as unknown as { parse: (v: unknown) => Record<string, unknown> };
    const parsed = input.parse({ from: "2026-11-23", to: "2026-11-29", groupBy: "project" });
    expect(parsed.scope).toBe("me");
    const out = (await tools.time_summary.execute!(parsed as never, OPTS)) as unknown as { scope: string };
    expect(filters[0].memberIds).toEqual([ME]);
    expect(out.scope).toBe("me: only Example Owner's own time");
    // personIds cannot widen scope me.
    await tools.time_summary.execute!(input.parse({ scope: "me", personIds: [OTHER], from: "2026-11-23", to: "2026-11-29", groupBy: "project" }) as never, OPTS);
    expect(filters[1].memberIds).toEqual([ME]);
  });

  it("reads everyone the person can see with scope workspace", async () => {
    const { data, filters } = recordingData();
    const tools = askTools(ctx, data);
    const input = tools.time_summary.inputSchema as unknown as { parse: (v: unknown) => Record<string, unknown> };
    const out = (await tools.time_summary.execute!(input.parse({ scope: "workspace", from: "2026-11-23", to: "2026-11-29", groupBy: "person" }) as never, OPTS)) as unknown as { scope: string };
    expect(filters[0].memberIds).toBeUndefined();
    expect(out.scope).toBe("workspace: everyone this person can see");
  });

  it("keeps the Capacity report to the person asking for scope me", async () => {
    const { data } = recordingData();
    const tools = askTools(ctx, data);
    const input = tools.capacity_report.inputSchema as unknown as { parse: (v: unknown) => Record<string, unknown> };
    const me = (await tools.capacity_report.execute!(input.parse({ from: "2026-11-23", to: "2026-11-29", period: "week" }) as never, OPTS)) as unknown as {
      scope: string;
      people: { person: string }[];
      total: { loggedHours: string };
    };
    expect(me.scope).toMatch(/^me:/);
    expect(me.people.map((p) => p.person)).toEqual(["Example Owner"]);
    expect(me.total.loggedHours).toBe("20.00");
    const all = (await tools.capacity_report.execute!(input.parse({ scope: "workspace", from: "2026-11-23", to: "2026-11-29", period: "week" }) as never, OPTS)) as unknown as { people: unknown[] };
    expect(all.people).toHaveLength(2);
  });

  it("tells the model to read first-person questions as me and to say the scope", () => {
    const text = askInstructions(ctx);
    expect(text).toContain('A question in the first person (I, me, my, mine, "did I", "have I") is about this person alone: scope "me"');
    expect(text).toContain("Never answer a first-person question with workspace figures.");
  });

  it("answers a first-person question with the person's own figures when the model leaves scope out", async () => {
    const { data, filters } = recordingData();
    const usage = {
      inputTokens: { total: 100, noCache: 100, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: 20, text: 20, reasoning: undefined },
    };
    let n = 0;
    const model = new MockLanguageModelV4({
      doStream: async () => {
        n += 1;
        const chunks: object[] =
          n === 1
            ? [
                { type: "tool-call", toolCallId: "c1", toolName: "time_summary", input: JSON.stringify({ from: "2026-11-23", to: "2026-11-29", groupBy: "project" }) },
                { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage },
              ]
            : [
                { type: "text-start", id: "t" },
                { type: "text-delta", id: "t", delta: "You logged **10.00** hours of your own time, November 23 to 29." },
                { type: "text-end", id: "t" },
                { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage },
              ];
        return { stream: simulateReadableStream({ chunks }) } as never;
      },
    });
    const noRouter = new MockLanguageModelV4({ doGenerate: async () => { throw new Error("rules route this"); } });
    const response = await runAssistant({
      ctx,
      messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "how many hours did I log last week?" }] }],
      models: { agent: model, agentId: "anthropic/claude-sonnet-5.5", router: noRouter, routerId: "anthropic/claude-haiku-5.5" },
      logData: {} as LogData,
      askData: data,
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
    expect(filters[0].memberIds).toEqual([ME]);
  });
});
