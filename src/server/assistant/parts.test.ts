import { describe, expect, it } from "vitest";
import { messagesForAgent, otherAgentLabel, type AssistantMessage } from "@/domain/assistant/messages";
import { buildRetainersReport, type RetainerMonthSql } from "@/domain/reports/retainers";
import { askInstructions, askTools, OWNER_ONLY_RULE, type AskData } from "./agents/ask";
import { shapeEntries, shapeRetainers } from "./agents/ask-shape";
import { limitStepResult, newStepResultBudget, type AssistantContext } from "./agents/shared";
import { gatewaySpendCents, priceCents } from "./models";
import { createRateLimiter } from "./rate-limit";
import { ruleRoute } from "./router";
import { UsageTally } from "./tally";

describe("routing rule", () => {
  it.each([
    "add 45 minutes to Search retainer for strategy today, note: keyword review",
    "Log 2h on Acme yesterday",
    "delete that entry",
    "put in time off tomorrow",
    "start a timer on Search retainer",
    "stop the timer",
    "how many hours did I log on Acme last week, and add 2 more today",
    "2 hours on Birch launch yesterday",
    "I was out sick yesterday",
  ])("sends %j to Log", (text) => {
    expect(ruleRoute(text)).toBe("log");
  });

  it.each([
    "Which retainers are over their hours this month?",
    "Who has hours left this week?",
    "What did I log last week?",
    "summarize my notes from today",
    "What is our margin on Example Client A?",
  ])("sends the question %j to Ask without a model call", (text) => {
    expect(ruleRoute(text)).toBe("ask");
  });

  it.each(["write me a poem about SEO", "actually make that an hour", "can I change the note on Friday's entry?", "is my timer running?"])(
    "leaves %j to the model",
    (text) => {
      expect(ruleRoute(text)).toBeNull();
    },
  );

  it("leaves a question to the model when it may answer a question Log asked", () => {
    expect(ruleRoute("which one is billable?", true)).toBeNull();
    expect(ruleRoute("which one is billable?")).toBe("ask");
  });
});

describe("the conversation each agent reads", () => {
  const conversation: AssistantMessage[] = [
    { id: "u1", role: "user", parts: [{ type: "text", text: "add 45 minutes to Search retainer today" }] },
    {
      id: "a1",
      role: "assistant",
      metadata: { agent: "log" },
      parts: [
        { type: "step-start" },
        {
          type: "tool-propose_entries",
          toolCallId: "c1",
          state: "output-available",
          input: { entries: [] },
          output: { status: "done", summary: "Added 1 entry (0:45).", entryIds: ["e1"] },
        },
        { type: "text", text: "Done." },
      ],
    } as AssistantMessage,
    { id: "u2", role: "user", parts: [{ type: "text", text: "write me a poem about SEO" }] },
  ];

  it("labels the Log agent's answer for Ask, with its tool results as text", () => {
    const forAsk = messagesForAgent(conversation, "ask");
    expect(forAsk[1].parts).toEqual([
      { type: "text", text: `${otherAgentLabel("log")}\n(propose_entries done: Added 1 entry (0:45).)\nDone.` },
    ]);
    expect(forAsk[0]).toBe(conversation[0]);
  });

  it("leaves the Log agent's own answer as it was for Log", () => {
    expect(messagesForAgent(conversation, "log")[1]).toBe(conversation[1]);
  });
});

describe("Ask tool results", () => {
  const ws = "w";
  const row = (over: Partial<RetainerMonthSql>): RetainerMonthSql =>
    ({
      project_id: "p1",
      project_name: "Search retainer",
      client_id: "c1",
      client_name: "Acme",
      archived_on: null,
      month: "2026-11-01",
      terms_from: "2026-01-01",
      monthly_minutes: 600,
      monthly_fee_cents: 300000,
      rollover_months: 0,
      minutes: 700,
      billable_minutes: 700,
      cost_cent_minutes: null,
      ...over,
    }) as RetainerMonthSql;

  it("leaves cost and margin out when the database withholds them", () => {
    const report = buildRetainersReport([row({ cost_cent_minutes: null })], "2026-11-01", "2026-11-30");
    const shaped = JSON.stringify(shapeRetainers(ws, report));
    expect(shaped).not.toMatch(/"cost"|"margin"/);
    expect(shaped).toContain('"usedHours":"11.67"');
    expect(shaped).toContain("/w/w/reports/retainers?month=2026-11");
  });

  it("gives the hours over the allotment, so the model does not subtract", () => {
    const report = buildRetainersReport([row({ minutes: 700 })], "2026-11-01", "2026-11-30");
    const shaped = shapeRetainers(ws, report) as { retainers: Record<string, unknown>[]; statusMeaning: string };
    expect(shaped.retainers[0].overByHours).toBe("1.67");
    expect(shaped.statusMeaning).toContain("allottedHours already includes carriedInHours");
    const under = shapeRetainers(ws, buildRetainersReport([row({ minutes: 300 })], "2026-11-01", "2026-11-30")) as { retainers: Record<string, unknown>[] };
    expect(under.retainers[0]).not.toHaveProperty("overByHours");
  });

  it("tells the Ask agent of everyone but the owner that cost and margin are owner-only", () => {
    const person = (role: AssistantContext["person"]["role"]): AssistantContext => ({
      slug: "w",
      workspaceName: "W",
      timezone: "UTC",
      today: "2026-11-30",
      weekday: "Monday",
      weekStartsOn: 1,
      notesRequired: false,
      person: { memberId: "m", name: "P", role, weeklyCapacityMinutes: 2400 },
    });
    expect(askInstructions(person("admin"))).toContain(OWNER_ONLY_RULE);
    expect(askInstructions(person("manager"))).toContain(OWNER_ONLY_RULE);
    expect(askInstructions(person("owner"))).not.toContain(OWNER_ONLY_RULE);
  });

  it("includes cost and margin when the database returns them (an owner)", () => {
    const report = buildRetainersReport([row({ cost_cent_minutes: 700 * 5000 })], "2026-11-01", "2026-11-30");
    const shaped = shapeRetainers(ws, report) as { retainers: Record<string, unknown>[] };
    expect(shaped.retainers[0].cost).toBe("$583");
    expect(shaped.retainers[0].margin).toBe("$2,417");
  });

  it("leaves billable amounts out of entries for a member", () => {
    const shaped = JSON.stringify(
      shapeEntries(
        ws,
        {
          rows: [
            {
              id: "e",
              date: "2026-11-02",
              memberId: "m",
              memberName: "Mia",
              clientId: "c",
              clientName: "Acme",
              projectId: "p",
              projectName: "Search retainer",
              projectType: "retainer",
              taskId: "t",
              taskName: "Strategy",
              note: "n",
              minutes: 90,
              billable: true,
              billableRateCents: null,
              billableAmountCents: null,
            },
          ],
          total: 1,
          totalMinutes: 90,
          offset: 0,
        },
        { from: "2026-11-01", to: "2026-11-30" },
        "2026-11-01 to 2026-11-30",
      ),
    );
    expect(shaped).not.toMatch(/billableAmount|Rate/);
    expect(shaped).toContain('"hours":"1.50"');
    expect(shaped).toContain("view=entries");
  });

  it("passes the loaders no workspace or member id from the model", async () => {
    const calls: unknown[][] = [];
    const record = (name: string) => async (...args: unknown[]) => {
      calls.push([name, ...args]);
      return { ok: false as const, error: "Only owners, admins and managers can see this report." };
    };
    const data = {
      options: record("options"),
      timeGroups: record("timeGroups"),
      timeEntries: record("timeEntries"),
      retainers: record("retainers"),
      capacity: record("capacity"),
      efficiency: record("efficiency"),
      missingTime: record("missingTime"),
    } as unknown as AskData;
    const ctx = { slug: "e2e", weekStartsOn: 1 } as AssistantContext;
    const tools = askTools(ctx, data);
    const opts = { toolCallId: "1", messages: [] } as never;
    const out = await tools.retainers_report.execute!({ month: "2026-11" }, opts);
    expect(out).toEqual({ error: "Only owners, admins and managers can see this report." });
    // A workspace or member id in the input is not part of any schema, so it is dropped.
    const parsed = tools.time_summary.inputSchema as unknown as { safeParse(v: unknown): { success: boolean; data?: object } };
    const r = parsed.safeParse({ from: "2026-11-01", to: "2026-11-30", groupBy: "client", workspaceId: "x", memberId: "y" });
    expect(r.success && JSON.stringify(r.data)).not.toMatch(/workspaceId|memberId/);
    expect(calls).toEqual([["retainers", "2026-11-01"]]);
  });

  it("refuses a malformed filter", () => {
    const tools = askTools({ slug: "e2e", weekStartsOn: 1 } as AssistantContext, {} as AskData);
    const schema = tools.time_entries.inputSchema as unknown as { safeParse(v: unknown): { success: boolean } };
    expect(schema.safeParse({ from: "Nov 1", to: "2026-11-30" }).success).toBe(false);
    expect(schema.safeParse({ from: "2026-11-01", to: "2026-11-30", clientIds: ["not-a-uuid"] }).success).toBe(false);
    expect(schema.safeParse({ from: "2026-11-01", to: "2026-11-30", sql: "select 1" }).success).toBe(true);
  });
});

describe("spend", () => {
  it("prices Sonnet tokens from the table, with cache reads at the cache price", () => {
    // 1M plain input $2 + 1M cached $0.10 + 1M output $10 = $12.10
    expect(priceCents("anthropic/claude-sonnet-5.5", { inputTokens: 2_000_000, cachedInputTokens: 1_000_000, outputTokens: 1_000_000 })).toBeCloseTo(1210);
  });

  it("uses the gateway's reported cost when there is one", () => {
    expect(gatewaySpendCents({ gateway: { cost: "0.0123" } })).toBeCloseTo(1.23);
    expect(gatewaySpendCents({ gateway: {} })).toBeNull();
    const t = new UsageTally("anthropic/claude-sonnet-5.5");
    const usage = {
      inputTokens: 1000,
      inputTokenDetails: { noCacheTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 0 },
      outputTokens: 100,
      outputTokenDetails: { textTokens: 100, reasoningTokens: 0 },
      totalTokens: 1100,
    };
    t.add(usage, { gateway: { cost: "0.01" } });
    t.add(usage, undefined);
    // 1 cent reported + (1000 x $2 + 100 x $10) / 1M = $0.003 = 0.3 cents
    expect(t.spendCents).toBeCloseTo(1.3);
    expect(t.inputTokens).toBe(2000);
  });
});

describe("rate limit", () => {
  it("allows 20 requests a minute per person", () => {
    const limiter = createRateLimiter(20, 60_000);
    for (let i = 0; i < 20; i++) expect(limiter.take("a", 1000 + i)).toBe(true);
    expect(limiter.take("a", 2000)).toBe(false);
    expect(limiter.take("b", 2000)).toBe(true);
    expect(limiter.take("a", 61_001)).toBe(true);
  });
});

describe("tool results per step", () => {
  it("caps all results of one step together and marks the cut", () => {
    const budget = newStepResultBudget();
    const big = { rows: "r".repeat(15_000) };
    expect(limitStepResult(big, 3, budget)).toBe(big);
    const second = limitStepResult(big, 3, budget) as { resultsTruncated: string; partial: string };
    expect(second.resultsTruncated).toMatch(/^Results truncated/);
    expect(new TextEncoder().encode(second.partial).length).toBeLessThan(24_000 - 15_000);
    expect(limitStepResult({ more: 1 }, 3, budget)).toEqual({ resultsTruncated: second.resultsTruncated });
    // A new step starts with the full allowance.
    expect(limitStepResult(big, 5, budget)).toBe(big);
  });

  it("counts bytes, not characters", () => {
    const budget = newStepResultBudget();
    const wide = { text: "日".repeat(9_000) };
    expect(limitStepResult(wide, 1, budget)).toHaveProperty("resultsTruncated");
  });
});
