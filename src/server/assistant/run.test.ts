// The agent loop with mock models: a proposal stops the loop until the person confirms, the
// confirmed write's result goes back to the model as the tool result, a refusal from saveEntry
// reaches the person, and a request never runs more than MAX_STEPS model steps.
import { readUIMessageStream, simulateReadableStream, type UIMessageChunk } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { applyProposal, type WriteActions } from "../../app/w/[slug]/assistant/apply";
import { messagesError, messagesToSend, type AssistantMessage } from "../../domain/assistant/messages";
import { resolveEntries, type ResolveEnv } from "../../domain/assistant/resolve";
import { proposeEntriesInput } from "../../domain/assistant/schemas";
import type { AskData } from "./agents/ask";
import type { LogData } from "./agents/log";
import { MAX_OUTPUT_TOKENS, MAX_STEPS, type AssistantContext } from "./agents/shared";
import { estimateInputTokens, estimateTokens, MAX_INPUT_TOKENS, requestReserveCents, stepWorstCents } from "./models";
import { runAssistant, TOO_LARGE_MESSAGE } from "./run";
import type { UsageTally } from "./tally";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const TASK = "22222222-2222-4222-8222-222222222222";
const ME = "33333333-3333-4333-8333-333333333333";

const ctx: AssistantContext = {
  slug: "e2e",
  workspaceName: "Example Workspace",
  timezone: "America/Chicago",
  today: "2026-11-30",
  weekday: "Monday",
  weekStartsOn: 1,
  notesRequired: true,
  person: { memberId: ME, name: "Example Person", role: "member", weeklyCapacityMinutes: 2400 },
};

const projects = [
  { id: PROJECT, name: "Search retainer", clientName: "Example Client", color: 1, clientLogoUrl: null, type: "retainer", tasks: [{ id: TASK, name: "Strategy" }] },
];

const logData: LogData = {
  projects: async () => ({ ok: true, value: { projects, labels: { projects: {}, tasks: {} } } }),
  entries: async () => ({ ok: true, value: [] }),
};
const askData = {} as AskData;

const usage = {
  inputTokens: { total: 100, noCache: 100, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
};

type Step = { toolCall?: { name: string; input: object }; text?: string };

function streamOf(step: Step, n: number) {
  const chunks: object[] = step.toolCall
    ? [
        { type: "tool-call" as const, toolCallId: `call-${n}`, toolName: step.toolCall.name, input: JSON.stringify(step.toolCall.input) },
        { type: "finish" as const, finishReason: { unified: "tool-calls" as const, raw: undefined }, usage },
      ]
    : [
        { type: "text-start" as const, id: `t${n}` },
        { type: "text-delta" as const, id: `t${n}`, delta: step.text ?? "" },
        { type: "text-end" as const, id: `t${n}` },
        { type: "finish" as const, finishReason: { unified: "stop" as const, raw: undefined }, usage },
      ];
  // The chunks follow the v4 stream part shapes from the AI SDK testing guide.
  return { stream: simulateReadableStream({ chunks }) } as never;
}

/** A model that plays the steps in order, then repeats the last one. */
function scripted(steps: Step[]) {
  let n = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const step = steps[Math.min(n, steps.length - 1)];
      n += 1;
      return streamOf(step, n);
    },
  });
}

const router = new MockLanguageModelV4({
  doGenerate: async () => {
    throw new Error("The router model should not be called for a write request.");
  },
});

/** Runs one request and returns the assistant message it streamed. */
async function run(model: MockLanguageModelV4, messages: AssistantMessage[], recorded: { agent: string; tally: UsageTally }[] = []) {
  const response = await runAssistant({
    ctx,
    messages,
    models: { agent: model, agentId: "anthropic/claude-sonnet-5.5", router, routerId: "anthropic/claude-haiku-5.5" },
    logData,
    askData,
    budgetCents: 500,
    recordUsage: async (agent, tally) => {
      recorded.push({ agent, tally });
    },
  });
  const text = await response.text();
  const chunks: UIMessageChunk[] = text
    .split("\n")
    .filter((l) => l.startsWith("data: ") && l !== "data: [DONE]")
    .map((l) => JSON.parse(l.slice(6)));
  const last = messages.at(-1);
  let message: AssistantMessage | undefined;
  for await (const m of readUIMessageStream<AssistantMessage>({
    message: last?.role === "assistant" ? last : undefined,
    stream: simulateReadableStream({ chunks, initialDelayInMs: null, chunkDelayInMs: null }),
  })) {
    message = m;
  }
  return message!;
}

const user = (text: string): AssistantMessage => ({ id: `u-${text.length}`, role: "user", parts: [{ type: "text", text }] });

const env: ResolveEnv = { projects, today: ctx.today, weekStartsOn: 1, notesRequired: true };

/** The panel's part: resolve the proposal, apply it with the given actions, and set the tool output. */
async function confirm(message: AssistantMessage, actions: WriteActions): Promise<AssistantMessage> {
  const parts = await Promise.all(
    message.parts.map(async (p) => {
      if (p.type !== "tool-propose_entries" || !("input" in p)) return p;
      const input = proposeEntriesInput.parse(p.input);
      const resolved = resolveEntries(input, env);
      if (!resolved.ok) throw new Error(resolved.clarify.question);
      const applied = await applyProposal(resolved.value, ME, actions);
      return { ...p, state: "output-available", output: applied.outcome } as typeof p;
    }),
  );
  return { ...message, parts };
}

function promptText(model: MockLanguageModelV4, call: number): string {
  return JSON.stringify(model.doStreamCalls[call].prompt);
}

const savedEntry = {
  id: "44444444-4444-4444-8444-444444444444",
  memberId: ME,
  projectId: PROJECT,
  taskId: TASK,
  entryDate: "2026-11-29",
  minutes: 120,
  note: "keyword review",
  start: null,
  end: null,
};

describe("assistant agent loop", () => {
  const proposal = {
    entries: [{ date: "yesterday", project: "Search retainer", task: "Strategy", duration: "2h", note: "keyword review" }],
  };

  it("stops at a proposal, writes only on confirm, and returns the result to the model", async () => {
    const model = scripted([
      { toolCall: { name: "list_projects", input: {} } },
      { toolCall: { name: "propose_entries", input: proposal } },
      { text: "Added 2:00 to Search retainer for Sunday, November 29." },
    ]);
    const recorded: { agent: string; tally: UsageTally }[] = [];
    const first = await run(model, [user("add 2 hours to Search retainer yesterday, note: keyword review")], recorded);

    expect(first.metadata?.agent).toBe("log");
    expect(model.doStreamCalls).toHaveLength(2);
    const pending = first.parts.find((p) => p.type === "tool-propose_entries");
    expect(pending && "state" in pending ? pending.state : null).toBe("input-available");
    expect(recorded.map((r) => r.agent)).toEqual(["log"]);
    expect(recorded[0].tally.inputTokens).toBe(200);

    const writes: unknown[] = [];
    const confirmed = await confirm(first, {
      save: async (input) => {
        writes.push(input);
        return { ok: true, entry: savedEntry };
      },
      remove: async () => ({ ok: true }),
      copy: async () => ({ ok: true, entries: [], copied: 0, skipped: 0 }),
      logCalendar: async () => ({ ok: false, error: "Not a calendar event." }),
    });
    expect(writes).toEqual([
      { memberId: ME, projectId: PROJECT, taskId: TASK, entryDate: "2026-11-29", minutes: 120, note: "keyword review" },
    ]);

    const second = await run(model, [user("add 2 hours"), confirmed]);
    expect(model.doStreamCalls).toHaveLength(3);
    expect(promptText(model, 2)).toContain('"status":"done"');
    expect(promptText(model, 2)).toContain(savedEntry.id);
    expect(second.parts.some((p) => p.type === "text" && p.text.includes("Added 2:00"))).toBe(true);
  });

  it("reports a refusal from saveEntry to the person", async () => {
    const model = scripted([
      { toolCall: { name: "propose_entries", input: proposal } },
      { text: "That entry was not added. This month is closed." },
    ]);
    const first = await run(model, [user("log 2 hours to Search retainer yesterday")]);
    const refused = await confirm(first, {
      save: async () => ({ ok: false, error: "This month is closed." }),
      remove: async () => ({ ok: true }),
      copy: async () => ({ ok: true, entries: [], copied: 0, skipped: 0 }),
      logCalendar: async () => ({ ok: false, error: "Not a calendar event." }),
    });
    const part = refused.parts.find((p) => p.type === "tool-propose_entries");
    expect(part && "output" in part ? part.output : null).toEqual({ status: "refused", error: "This month is closed." });

    const second = await run(model, [user("log 2 hours"), refused]);
    expect(promptText(model, 1)).toContain("This month is closed.");
    expect(second.parts.some((p) => p.type === "text" && p.text.includes("This month is closed."))).toBe(true);
  });

  it(`runs at most ${MAX_STEPS} model steps in one request`, async () => {
    const model = scripted([{ toolCall: { name: "list_projects", input: {} } }]);
    await run(model, [user("add an hour to something today")]);
    expect(model.doStreamCalls).toHaveLength(MAX_STEPS);
  });

  it("sends the model at most 60 messages, starting at a question", async () => {
    const model = scripted([{ text: "Done." }]);
    const history: AssistantMessage[] = [];
    for (let i = 0; i < 40; i++) {
      history.push({ id: `u${i}`, role: "user", parts: [{ type: "text", text: `add ${i} minutes today` }] });
      history.push({ id: `a${i}`, role: "assistant", metadata: { agent: "log" }, parts: [{ type: "text", text: `ok ${i}` }] });
    }
    history.push(user("add 5 minutes today"));
    await run(model, history);
    const prompt = model.doStreamCalls[0].prompt.filter((m) => m.role !== "system");
    expect(prompt.length).toBeLessThanOrEqual(60);
    expect(prompt[0].role).toBe("user");
    expect(JSON.stringify(prompt)).not.toContain("add 0 minutes today");
  });
});

describe("spend per request", () => {
  const base = (model: MockLanguageModelV4, recorded: { agent: string; tally: UsageTally }[], budgetCents: number, abortSignal?: AbortSignal) =>
    runAssistant({
      ctx,
      messages: [user("add an hour to Search retainer today")],
      models: { agent: model, agentId: "anthropic/claude-sonnet-5.5", router, routerId: "anthropic/claude-haiku-5.5" },
      logData,
      askData,
      budgetCents,
      recordUsage: async (agent, tally) => {
        recorded.push({ agent, tally });
      },
      abortSignal,
    });

  it("ends the request before a step whose worst cost would cross the reservation, and tells the person", async () => {
    // Step 1 costs 0.04 cents; step 2's worst case (about 4,000 input tokens at $2.50 and 1,500
    // output tokens at $10) is about 2.5 cents, which a 2-cent reservation cannot hold.
    const model = scripted([{ toolCall: { name: "list_projects", input: {} } }]);
    const recorded: { agent: string; tally: UsageTally }[] = [];
    const body = await (await base(model, recorded, 2)).text();
    expect(model.doStreamCalls).toHaveLength(1);
    expect(body).toContain(TOO_LARGE_MESSAGE);
    expect(recorded).toHaveLength(1);
    expect(recorded[0].tally.spendCents).toBeCloseTo(0.04);
  });

  it("runs the next step when its worst cost fits", async () => {
    const model = scripted([{ toolCall: { name: "list_projects", input: {} } }, { text: "Done." }]);
    const body = await (await base(model, [], 10)).text();
    expect(model.doStreamCalls).toHaveLength(2);
    expect(body).not.toContain(TOO_LARGE_MESSAGE);
  });

  /** A model whose first step streams slowly, so a test can stop it in flight. */
  function slowModel() {
    return new MockLanguageModelV4({
      doStream: async ({ abortSignal }) => {
        const chunks: object[] = [{ type: "text-start", id: "t" }];
        for (let i = 0; i < 100; i++) chunks.push({ type: "text-delta", id: "t", delta: "word " });
        chunks.push({ type: "text-end", id: "t" }, { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage });
        const stream = simulateReadableStream({ chunks, chunkDelayInMs: 20 });
        abortSignal?.addEventListener("abort", () => void stream.cancel().catch(() => undefined));
        return { stream } as never;
      },
    });
  }

  async function stopInFlight(budgetCents: number) {
    const controller = new AbortController();
    const recorded: { agent: string; tally: UsageTally }[] = [];
    const response = await base(slowModel(), recorded, budgetCents, controller.signal);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let seen = "";
    while (!seen.includes("text-delta")) seen += decoder.decode((await reader.read()).value);
    await reader.cancel();
    // The cancel reaches the agent's stream through the response's pipe; wait for the record.
    for (let i = 0; i < 100 && recorded.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    return recorded;
  }

  it("counts a step stopped in flight at its worst cost when its usage never arrives", async () => {
    const recorded = await stopInFlight(500);
    expect(recorded).toHaveLength(1);
    const first = estimateInputTokens(messagesToSend([user("add an hour to Search retainer today")]));
    expect(recorded[0].tally.spendCents).toBeCloseTo(stepWorstCents(first, MAX_OUTPUT_TOKENS));
  });

  it("never counts a stopped step above the reservation", async () => {
    const recorded = await stopInFlight(1);
    expect(recorded[0].tally.spendCents).toBeCloseTo(1);
  });

  it("settles at zero when the model call fails before it streams anything, as a gateway refusal does", async () => {
    const refused = new MockLanguageModelV4({
      doStream: async () => {
        throw Object.assign(new Error("Free tier users do not have access to this model"), { statusCode: 403 });
      },
    });
    const recorded: { agent: string; tally: UsageTally }[] = [];
    const body = await (await base(refused, recorded, 500)).text();
    expect(body).toContain("no credits");
    expect(recorded).toHaveLength(1);
    expect(recorded[0].tally.spendCents).toBe(0);
  });

  it("keeps the worst-case charge when a call fails for a reason that may have been billed", async () => {
    const broken = new MockLanguageModelV4({
      doStream: async () => {
        throw Object.assign(new Error("upstream connection reset"), { statusCode: 502 });
      },
    });
    const recorded: { agent: string; tally: UsageTally }[] = [];
    await (await base(broken, recorded, 500)).text();
    expect(recorded).toHaveLength(1);
    expect(recorded[0].tally.spendCents).toBeGreaterThan(0);
  });

  it("estimates input at one token per three UTF-8 bytes plus the instructions", () => {
    const messages = [{ id: "1", role: "user", parts: [{ type: "text", text: "x".repeat(2_999) }] }];
    const json = JSON.stringify(messages).length;
    expect(estimateInputTokens(messages)).toBe(Math.ceil(json / 3) + 4_000);
    // "é" is two bytes and "日" three, so non-ASCII text is not undercounted.
    expect(estimateTokens("é".repeat(300))).toBe(200);
    expect(estimateTokens("日".repeat(300))).toBe(300);
  });

  it("reserves more for a longer conversation, counting the context that grows with each step", () => {
    const small = requestReserveCents(5_000, MAX_STEPS, 1_500);
    const large = requestReserveCents(MAX_INPUT_TOKENS, MAX_STEPS, 1_500);
    expect(large).toBeGreaterThan(small);
    // 8 x 60,000 + 28 x (1,500 + 8,000) tokens at the $2.50 cache-write price, 8 x 1,500 output at $10, plus routing.
    expect(large).toBe(Math.ceil(((8 * 60_000 + 28 * 9_500) * 2.5 + 8 * 1_500 * 10) / 10_000 + 0.04));
  });

  it("refuses a conversation over the ceiling and a message over the length cap", () => {
    const long = Array.from({ length: 60 }, (_, i) => ({
      id: `${i}`,
      role: i % 2 === 0 ? "user" : "assistant",
      parts: [{ type: "text", text: "y".repeat(i % 2 === 0 ? 3_000 : 3_500) }],
    }));
    expect(messagesError(long)).toBeNull();
    expect(estimateInputTokens(long)).toBeGreaterThan(MAX_INPUT_TOKENS);
    expect(messagesError([{ role: "user", parts: [{ type: "text", text: "z".repeat(4_001) }] }])).toMatch(/under 4,000 characters/);
    expect(messagesError(Array(61).fill(user("hi")))).toMatch(/too long/);
  });
});

describe("Log after a timer result", () => {
  const timerTurn = (output: object): AssistantMessage[] => [
    user("start my timer on Search retainer"),
    {
      id: "a-timer",
      role: "assistant",
      metadata: { agent: "log" },
      parts: [
        { type: "step-start" },
        {
          type: "tool-start_timer",
          toolCallId: "call-1",
          state: "output-available",
          input: { project: "Search retainer", task: "Strategy" },
          output,
        },
      ],
    } as unknown as AssistantMessage,
  ];

  it("ends without a model call when the timer result says done, so nothing repeats the panel's line", async () => {
    const model = scripted([{ text: "Your timer is running on Search retainer." }]);
    const recorded: { agent: string; tally: UsageTally }[] = [];
    const message = await run(model, timerTurn({ status: "done", summary: "Started the timer on Example Client / Search retainer, Strategy." }), recorded);
    expect(model.doStreamCalls).toHaveLength(0);
    // The reservation is settled once, at zero, so no pending amount stays against the limit.
    expect(recorded.map((r) => [r.agent, r.tally.spendCents])).toEqual([["log", 0]]);
    const text = message.parts.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("");
    expect(text).toBe("");
  });

  it("calls the model when the timer was refused, so the reason reaches the person", async () => {
    const model = scripted([{ text: "This month is closed." }]);
    await run(model, timerTurn({ status: "refused", error: "This month is closed." }));
    expect(model.doStreamCalls).toHaveLength(1);
  });

  it("asks the model for the lowest thinking level", async () => {
    const model = scripted([{ text: "Which project?" }]);
    await run(model, [user("add 2 hours today")]);
    expect((model.doStreamCalls[0] as { reasoning?: string }).reasoning).toBe("minimal");
  });
});
