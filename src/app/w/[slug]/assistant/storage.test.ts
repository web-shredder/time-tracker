import { describe, expect, it } from "vitest";
import { clearAssistantKeys, conversationKey, OPEN_KEY, parseConversation } from "./storage";

function memory(entries: Record<string, string>) {
  const map = new Map(Object.entries(entries));
  return {
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => void map.delete(k),
    keys: () => [...map.keys()],
  };
}

describe("assistant storage", () => {
  it("keys the conversation by workspace and signed-in user", () => {
    expect(conversationKey("e2e", "user-1")).toBe("assistant:v2:e2e:user-1");
    expect(conversationKey("e2e", "user-1")).not.toBe(conversationKey("e2e", "user-2"));
    expect(conversationKey("a", "user-1")).not.toBe(conversationKey("b", "user-1"));
  });

  it("discards a stored conversation of another user", () => {
    const raw = JSON.stringify({ userId: "user-1", messages: [{ id: "m", role: "user", parts: [] }], proposals: {} });
    expect(parseConversation(raw, "user-1")?.messages).toHaveLength(1);
    expect(parseConversation(raw, "user-2")).toBeNull();
    expect(parseConversation(JSON.stringify({ messages: [] }), "user-1")).toBeNull();
    expect(parseConversation("not json", "user-1")).toBeNull();
    expect(parseConversation(null, "user-1")).toBeNull();
  });

  it("clears every assistant key, including the old local storage ones, and nothing else", () => {
    const session = memory({ "assistant:v2:e2e:u": "{}", [OPEN_KEY]: "1", other: "x" });
    const local = memory({ "assistant:v1:e2e:m": "{}", theme: "dark" });
    clearAssistantKeys(session, local);
    expect(session.keys()).toEqual(["other"]);
    expect(local.keys()).toEqual(["theme"]);
  });
});
