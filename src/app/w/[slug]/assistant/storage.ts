// Where the panel keeps the conversation: this tab's session storage, keyed by workspace and by
// the signed-in user's id. It survives moving between screens and reloads in the tab, and is gone
// when the tab closes. A stored conversation of another user is discarded on load, and every
// assistant key is cleared before sign-out, so answers (which for an owner can hold cost and
// margin) do not stay on the machine.

import type { AssistantMessage } from "@/domain/assistant/messages";
import type { Proposal } from "@/domain/assistant/resolve";

export type StoredConversation = {
  userId: string;
  messages: AssistantMessage[];
  proposals: Record<string, Proposal>;
  /** Choices the person tapped, such as the time off task, kept for the conversation. */
  choices?: Record<string, string>;
};

const PREFIX = "assistant:v2:";
/** The prefix of the earlier local storage keys, cleared at sign-out. */
const OLD_PREFIX = "assistant:v1:";
export const OPEN_KEY = "assistant:open";

export function conversationKey(slug: string, userId: string): string {
  return `${PREFIX}${slug}:${userId}`;
}

/** The stored conversation, or null when there is none, it cannot be read, or it belongs to another user. */
export function parseConversation(raw: string | null, userId: string): StoredConversation | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredConversation>;
    if (parsed.userId !== userId || !Array.isArray(parsed.messages)) return null;
    const choices = parsed.choices && typeof parsed.choices === "object" ? parsed.choices : {};
    return { userId, messages: parsed.messages, proposals: parsed.proposals ?? {}, choices };
  } catch {
    return null;
  }
}

/** Removes every assistant key from the given storage areas. */
export function clearAssistantKeys(...areas: (Pick<Storage, "length" | "key" | "removeItem"> | null | undefined)[]): void {
  for (const area of areas) {
    if (!area) continue;
    const keys: string[] = [];
    for (let i = 0; i < area.length; i++) {
      const k = area.key(i);
      if (k && (k.startsWith(PREFIX) || k.startsWith(OLD_PREFIX) || k === OPEN_KEY)) keys.push(k);
    }
    for (const k of keys) area.removeItem(k);
  }
}

/** Clears the assistant's keys in this browser; called before the sign-out request. */
export function clearAssistantStorage(): void {
  try {
    clearAssistantKeys(window.sessionStorage, window.localStorage);
  } catch {
    // Storage blocked: nothing was stored.
  }
}
