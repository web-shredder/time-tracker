// One assistant request: choose the agent, run it, stream its answer to the panel, and record the
// usage. The route handler checks who is asking and the limits first; this part takes the models
// and the data reads as arguments, so tests run it with mock models.

import {
  createAgentUIStream,
  createUIMessageStreamResponse,
  type LanguageModel,
  type LanguageModelUsage,
  type ProviderMetadata,
  type UIMessageChunk,
} from "ai";
import { messagesForAgent, messagesToSend, textOf, type AgentName, type AssistantMessage } from "@/domain/assistant/messages";
import { createAskAgent, type AskData } from "./agents/ask";
import { createLogAgent, type LogData } from "./agents/log";
import { createManageAgent } from "./agents/manage";
import type { AssistantContext } from "./agents/shared";
import { MAX_OUTPUT_TOKENS } from "./agents/shared";
import { estimateInputTokens, estimateTokens, stepWorstCents } from "./models";
import { UsageTally } from "./tally";
import { routeMessage } from "./router";

export type RunInput = {
  ctx: AssistantContext;
  messages: AssistantMessage[];
  models: { agent: LanguageModel; agentId: string; router: LanguageModel; routerId: string };
  logData: LogData;
  askData: AskData;
  /** The amount reserved for this request, in cents; the answer stops once its spend reaches it. */
  budgetCents: number;
  recordUsage: (agent: "router" | AgentName, tally: UsageTally) => Promise<void>;
  abortSignal?: AbortSignal;
};

/** A plain sentence for a failed model call. */
export function errorMessage(error: unknown): string {
  const text = error instanceof Error ? `${error.message} ${String((error as { cause?: unknown }).cause ?? "")}` : String(error);
  if (/free tier|credits|insufficient/i.test(text)) {
    return "The assistant's AI Gateway account has no credits. An owner needs to add credits before it can answer.";
  }
  if (/rate limit|429/i.test(text)) return "The model is busy. Try again in a minute.";
  return "The assistant could not answer. Try again.";
}

/** The agent for this request: the one that is mid-answer, or a fresh routing choice for a new message. */
async function chooseAgent(input: RunInput, sent: AssistantMessage[]): Promise<AgentName> {
  const last = sent.at(-1);
  // After the panel adds a tool result (a confirmed proposal, a timer start), the same agent continues.
  if (last && last.role === "assistant") return last.metadata?.agent ?? "log";
  const previousAnswer = [...sent].reverse().find((m) => m.role === "assistant");
  const routed = await routeMessage({
    text: last ? textOf(last) : "",
    previous: previousAnswer ? { agent: previousAnswer.metadata?.agent ?? "ask", text: textOf(previousAnswer) } : null,
    model: input.models.router,
    abortSignal: input.abortSignal,
  });
  if (routed.usage) {
    const tally = new UsageTally(input.models.routerId);
    tally.add(routed.usage, routed.providerMetadata);
    await input.recordUsage("router", tally);
  }
  return routed.agent;
}

export const TOO_LARGE_MESSAGE =
  "This request reached the most the assistant may spend on one answer, so it stopped. Ask a narrower question or start a new conversation.";

/** Chunks that show the model produced output in the step in flight. */
const STREAMED = new Set(["text-delta", "reasoning-delta", "tool-input-start", "tool-input-delta", "tool-input-available"]);

/** How long a stopped request waits for the step in flight to report its usage. */
const USAGE_WAIT_MS = 1000;

/**
 * True when the conversation ends with a Log step whose tool parts are only start_timer or
 * stop_timer results that say done. The panel shows those result lines itself, so the request ends
 * there without another model call; any answer to a question came before the timer call.
 */
export function endsWithDoneTimerResult(sent: AssistantMessage[]): boolean {
  const last = sent.at(-1);
  if (!last || last.role !== "assistant" || (last.metadata?.agent ?? "log") !== "log") return false;
  const parts = last.parts as { type: string; state?: string; output?: unknown }[];
  const lastStep = parts.map((p) => p.type).lastIndexOf("step-start");
  const step = parts.slice(lastStep + 1);
  const tools = step.filter((p) => p.type.startsWith("tool-"));
  if (tools.length === 0) return false;
  return tools.every(
    (p) =>
      (p.type === "tool-start_timer" || p.type === "tool-stop_timer") &&
      p.state === "output-available" &&
      (p.output as { status?: unknown } | undefined)?.status === "done",
  );
}

/**
 * Streams the chosen agent's answer and records its usage exactly once, when the stream ends,
 * fails or is cancelled (the person pressed Stop or closed the page).
 *
 * Before each further step the request projects that step's worst cost (the context so far at the
 * cache-write price plus the output cap); when it would cross the reservation, the step does not
 * run and the person is told. When the request stops while a step is in flight, the model call is
 * aborted first; if that step's usage does not arrive within a second, the step is counted at its
 * worst cost, never above the reservation. A step whose model call failed before it streamed
 * anything (a gateway refusal) is counted at zero.
 */
export async function runAssistant(input: RunInput): Promise<Response> {
  const sent = messagesToSend(input.messages);
  const name = await chooseAgent(input, sent);
  if (name === "log" && endsWithDoneTimerResult(sent)) {
    // Nothing to add to the timer line the panel shows: end the answer without a model call, and
    // settle the request's reservation at zero through the same call the model path uses, once.
    await input.recordUsage(name, new UsageTally(input.models.agentId));
    const chunks: UIMessageChunk[] = [{ type: "start", messageMetadata: { agent: name } }, { type: "finish" }];
    return createUIMessageStreamResponse({
      stream: new ReadableStream<UIMessageChunk>({
        start(controller) {
          for (const c of chunks) controller.enqueue(c);
          controller.close();
        },
      }),
    });
  }
  const tally = new UsageTally(input.models.agentId);

  const abort = new AbortController();
  if (input.abortSignal) {
    if (input.abortSignal.aborted) abort.abort();
    else input.abortSignal.addEventListener("abort", () => abort.abort(), { once: true });
  }

  // The estimated context of the next step: the first input, then what each step adds.
  let contextTokens = estimateInputTokens(sent);
  let inFlight = false;
  let inFlightInput = 0;
  // Whether the step in flight streamed anything, and whether the request failed. A model call that
  // fails before it streams anything (a gateway refusal, an authentication error) used no tokens.
  let stepStreamed = false;
  let failed = false;
  // True only for failures known not to be billed: HTTP 401, 402 or 403 from the gateway.
  let unbilledRefusal = false;
  let stepEnded: () => void = () => {};

  let overBudget = false;
  let lastFinish: string | undefined;
  const hooks = {
    stop: () => {
      // Only a step that ended in tool calls leads to another step.
      if (lastFinish !== "tool-calls") return false;
      if (tally.spendCents + stepWorstCents(contextTokens, MAX_OUTPUT_TOKENS) > input.budgetCents) overBudget = true;
      return overBudget;
    },
    beforeStep: () => {
      inFlight = true;
      stepStreamed = false;
      inFlightInput = contextTokens;
    },
  };

  let recorded = false;
  const record = async () => {
    if (recorded) return;
    recorded = true;
    if (inFlight && failed && !stepStreamed && unbilledRefusal) {
      // The gateway refused the call before a provider accepted it (authentication, payment or
      // permission), so nothing was charged. Any other failure keeps the worst-case charge below.
      inFlight = false;
    }
    if (inFlight) {
      abort.abort();
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, USAGE_WAIT_MS);
        stepEnded = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      if (inFlight) {
        const room = Math.max(0, input.budgetCents - tally.spendCents);
        tally.addEstimate(Math.min(stepWorstCents(inFlightInput, MAX_OUTPUT_TOKENS), room));
      }
    }
    await input.recordUsage(name, tally);
  };

  const options = {
    uiMessages: messagesForAgent(sent, name),
    abortSignal: abort.signal,
    messageMetadata: ({ part }: { part: { type: string } }) => (part.type === "start" ? { agent: name } : undefined),
    onStepEnd: (step: {
      usage: LanguageModelUsage;
      providerMetadata: ProviderMetadata | undefined;
      content: unknown;
      finishReason: string;
    }) => {
      tally.add(step.usage, step.providerMetadata);
      lastFinish = step.finishReason;
      contextTokens += estimateTokens(JSON.stringify(step.content));
      inFlight = false;
      stepEnded();
    },
    onError: (error: unknown) => {
      // A stopped request is not a failure: its step may have used tokens before the stop.
      if (!abort.signal.aborted) {
        failed = true;
        unbilledRefusal = isUnbilledRefusal(error);
      }
      console.error("Assistant answer failed", error instanceof Error ? error.message : error);
      return errorMessage(error);
    },
  };
  let source: ReadableStream<UIMessageChunk>;
  try {
    source =
      name === "log"
        ? await createAgentUIStream({ ...options, agent: createLogAgent(input.ctx, input.logData, input.models.agent, hooks) })
        : name === "manage"
          ? await createAgentUIStream({ ...options, agent: createManageAgent(input.ctx, input.askData, input.models.agent, hooks) })
          : await createAgentUIStream({ ...options, agent: createAskAgent(input.ctx, input.askData, input.models.agent, hooks) });
  } catch (error) {
    if (!abort.signal.aborted) {
      failed = true;
      unbilledRefusal = isUnbilledRefusal(error);
    }
    await record();
    throw error;
  }

  const reader = source.getReader();
  const stream = new ReadableStream<UIMessageChunk>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          await record();
          controller.close();
          return;
        }
        if (STREAMED.has(value.type)) stepStreamed = true;
        if (value.type === "finish" && overBudget) controller.enqueue({ type: "error", errorText: TOO_LARGE_MESSAGE });
        controller.enqueue(value);
      } catch (error) {
        if (!abort.signal.aborted) {
          failed = true;
          unbilledRefusal = isUnbilledRefusal(error);
        }
        await record();
        controller.error(error);
      }
    },
    async cancel(reason) {
      await record();
      await reader.cancel(reason).catch(() => undefined);
    },
  });
  return createUIMessageStreamResponse({ stream });
}

/** True when a model call failed with a status the gateway does not bill: 401, 402 or 403. */
export function isUnbilledRefusal(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const status = (current as { statusCode?: unknown; status?: unknown }).statusCode ?? (current as { status?: unknown }).status;
    if (status === 401 || status === 402 || status === 403) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}
