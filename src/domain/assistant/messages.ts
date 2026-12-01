// The assistant's message type and the part of a conversation that is sent to the server.

import type { UIMessage } from "ai";

export type AgentName = "log" | "ask" | "manage";

/** A chat message. The server stamps each answer with the agent that wrote it. */
export type AssistantMessage = UIMessage<{ agent?: AgentName }>;

/** At most this many messages of a conversation are sent with a request; older ones stay on screen only. */
export const MAX_SENT_MESSAGES = 60;

/**
 * The last `max` messages, starting at a user message so the model never sees an answer
 * without its question.
 */
export function messagesToSend<T extends { role: string }>(messages: T[], max = MAX_SENT_MESSAGES): T[] {
  const tail = messages.slice(-max);
  const firstUser = tail.findIndex((m) => m.role === "user");
  return firstUser <= 0 ? tail : tail.slice(firstUser);
}

/** The text of a message's text parts. */
export function textOf(message: { parts: { type: string; text?: string }[] }): string {
  return message.parts
    .filter((p) => p.type === "text")
    .map((p) => p.text ?? "")
    .join("\n")
    .trim();
}

/** The longest message a person may send, in characters of text. */
export const MAX_USER_TEXT_CHARS = 4_000;
/** The largest answer the server takes back, in characters of its JSON: eight tool results at their ceiling, with room. */
export const MAX_ANSWER_CHARS = 220_000;

/** A refusal for a conversation the server will not send, or null. Run on the messages after messagesToSend. */
export function messagesError(messages: { role: string; parts: unknown[] }[]): string | null {
  if (messages.length === 0) return "Write a message first.";
  if (messages.length > MAX_SENT_MESSAGES) return "This conversation is too long. Start a new conversation.";
  for (const m of messages) {
    if (m.role === "user" && textOf(m as { parts: { type: string; text?: string }[] }).length > MAX_USER_TEXT_CHARS) {
      return `Keep each message under ${MAX_USER_TEXT_CHARS.toLocaleString("en-US")} characters.`;
    }
    if (JSON.stringify(m).length > MAX_ANSWER_CHARS) return "This conversation is too long. Start a new conversation.";
  }
  return null;
}

/** The refusal when the workspace's assistant spend has reached its monthly limit. */
export const LIMIT_MESSAGE = "The assistant has reached this workspace's monthly limit.";

/** The label put before an answer the other agent wrote, so neither agent takes it for its own. */
export const AGENT_LABELS: Record<AgentName, string> = { log: "Log", ask: "Ask", manage: "Manage" };

export const otherAgentLabel = (agent: AgentName) => `[Earlier answer from the ${AGENT_LABELS[agent]} agent of this assistant]`;

const RESULT_CHARS = 600;

/** One tool part of the other agent as a line of text: its name and its result, or null when it has none. */
function toolLine(part: { type: string; toolName?: string; state?: string; output?: unknown }): string | null {
  if (part.state !== "output-available") return null;
  const name = part.type === "dynamic-tool" ? (part.toolName ?? "tool") : part.type.slice("tool-".length);
  const out = part.output as { status?: string; summary?: string; error?: string; question?: string } | undefined;
  let result: string;
  if (out?.status === "done") result = `done: ${out.summary ?? ""}`;
  else if (out?.status === "refused") result = `refused: ${out.error ?? ""}`;
  else if (out?.status === "cancelled") result = "cancelled by the person";
  else if (out?.status === "needs_clarification") result = `asked the person: ${out.question ?? ""}`;
  else {
    const json = JSON.stringify(part.output) ?? "";
    result = json.length > RESULT_CHARS ? `${json.slice(0, RESULT_CHARS)}...` : json;
  }
  return `(${name} ${result})`;
}

/**
 * The conversation as `agent` should read it. An answer the other agent wrote keeps its text but
 * is labelled as the other agent's, and its tool calls become one line each with their results:
 * the agent has no such tools, and without the label it reads the other agent's "Done." as its own.
 */
export function messagesForAgent(messages: AssistantMessage[], agent: AgentName): AssistantMessage[] {
  return messages.map((m) => {
    const by = m.metadata?.agent;
    if (m.role !== "assistant" || !by || by === agent) return m;
    const lines: string[] = [otherAgentLabel(by)];
    for (const part of m.parts) {
      if (part.type === "text") {
        if (part.text.trim()) lines.push(part.text.trim());
      } else if (part.type.startsWith("tool-") || part.type === "dynamic-tool") {
        const line = toolLine(part as { type: string });
        if (line) lines.push(line);
      }
    }
    return { ...m, parts: [{ type: "text", text: lines.join("\n") }] };
  });
}
