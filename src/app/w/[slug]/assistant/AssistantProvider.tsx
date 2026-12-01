"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, lastAssistantMessageIsCompleteWithToolCalls } from "ai";
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { formatDuration } from "@/domain/duration";
import { messagesToSend, type AssistantMessage } from "@/domain/assistant/messages";
import { resolveTimerStart, type Proposal, type ResolveEnv } from "@/domain/assistant/resolve";
import { startTimerInput, stopTimerInput, type WriteOutcome } from "@/domain/assistant/schemas";
import { todayIn } from "@/domain/week";
import type { Role } from "@/lib/session";
import { pickerFor } from "@/server/entries";
import { startTimer, stopTimer } from "@/server/timer";
import { screenOf } from "./screen";
import { conversationKey, OPEN_KEY, parseConversation, type StoredConversation } from "./storage";
import type { Entry, Labels, PickerProject } from "@/server/time-types";

// The assistant's state for one workspace and person. It sits in the workspace layout, so the
// panel keeps its open state and conversation while the person moves between screens. The
// conversation is kept per workspace and signed-in user in the browser tab; nothing about it
// is stored on the server. It is kept in this tab's session storage (storage.ts).

/** Fired on window after a confirmed proposal writes, so the Time screen can show the change. */
export const ASSISTANT_ENTRIES_EVENT = "assistant-entries";
export type AssistantEntriesDetail = { saved: Entry[]; deletedIds: string[] };

export type AssistantSetup = {
  slug: string;
  /** The signed-in user's id; the stored conversation is keyed by it. */
  userId: string;
  memberId: string;
  role: Role;
  timezone: string;
  weekStartsOn: 0 | 1;
  notesRequired: boolean;
  projects: PickerProject[];
  labels: Labels;
  /** The project of the person's latest entry, for the empty state's examples. */
  recentProject: string | null;
};

type AssistantApi = ReturnType<typeof useChat<AssistantMessage>> & {
  setup: AssistantSetup;
  open: boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  draft: string;
  setDraft: (text: string) => void;
  /** Proposals as the panel resolved and showed them, by tool call id. */
  proposals: Record<string, Proposal>;
  rememberProposal: (toolCallId: string, proposal: Proposal) => void;
  /** Sends a choice the person tapped, and keeps it under `key` for the conversation when given. */
  choose: (option: string, key?: string) => void;
  /** Tool calls the panel has started to resolve or run, so each runs once. */
  claimed: Set<string>;
  env: () => ResolveEnv;
  announce: (detail: AssistantEntriesDetail) => void;
  newConversation: () => void;
  /** Reads the person's projects again after a Manage change, so a following entry can name a new project. */
  refreshProjects: () => Promise<void>;
};

const AssistantContext = createContext<AssistantApi | null>(null);

export function useAssistant(): AssistantApi | null {
  return useContext(AssistantContext);
}

const MAX_STORED = 200;

/** A date as the proposal card writes it, such as "Mon, Nov 30". */
const DAY = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

function readStored(key: string, userId: string): StoredConversation | null {
  try {
    return parseConversation(window.sessionStorage.getItem(key), userId);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: StoredConversation) {
  try {
    if (value.messages.length === 0) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, JSON.stringify({ ...value, messages: value.messages.slice(-MAX_STORED) }));
  } catch {
    // Storage full or blocked: the conversation stays for this page view only.
  }
}

function readOpen(): boolean {
  try {
    return window.sessionStorage.getItem(OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

function writeOpen(open: boolean) {
  try {
    window.sessionStorage.setItem(OPEN_KEY, open ? "1" : "0");
  } catch {
    // Not kept across reloads.
  }
}

export function AssistantProvider({ setup, children }: { setup: AssistantSetup; children: ReactNode }) {
  const router = useRouter();
  const key = conversationKey(setup.slug, setup.userId);
  const [open, setOpenState] = useState(false);
  const [draft, setDraft] = useState("");
  const [proposals, setProposals] = useState<Record<string, Proposal>>({});
  const [choices, setChoices] = useState<Record<string, string>>({});
  const choicesRef = useRef(choices);
  useEffect(() => {
    choicesRef.current = choices;
  }, [choices]);
  const [loaded, setLoaded] = useState(false);
  // One set for the provider's life; tool calls are added as the panel starts them.
  const [claimed] = useState(() => new Set<string>());
  const setupRef = useRef(setup);
  useEffect(() => {
    setupRef.current = setup;
  }, [setup]);

  // Projects read again after a Manage change, used until the layout's own list catches up.
  const freshRef = useRef<{ projects: PickerProject[]; labels: Labels } | null>(null);
  const env = useCallback((): ResolveEnv => {
    const s = setupRef.current;
    const fresh = freshRef.current && freshRef.current.projects.length >= s.projects.length ? freshRef.current : null;
    return {
      projects: fresh?.projects ?? s.projects,
      labels: fresh?.labels ?? s.labels,
      today: todayIn(s.timezone),
      weekStartsOn: s.weekStartsOn,
      notesRequired: s.notesRequired,
      remembered: choicesRef.current,
    };
  }, []);

  const broadcastTimer = useCallback((entries: Entry[]) => {
    // The top bar's timer listens on this channel and reloads, and shows a stopped timer's entry.
    if (typeof BroadcastChannel === "undefined") return;
    const bc = new BroadcastChannel(`timer:${setupRef.current.slug}`);
    bc.postMessage({ entries });
    bc.close();
  }, []);

  const transport = useMemo(
    () =>
      new DefaultChatTransport<AssistantMessage>({
        api: `/api/w/${setup.slug}/assistant`,
        // The screen goes with each request, so the agents can resolve "this project" and "this client".
        prepareSendMessagesRequest: ({ id, messages }) => ({
          body: { id, messages: messagesToSend(messages), screen: screenOf(window.location.pathname, window.location.search, setup.slug) },
        }),
      }),
    [setup.slug],
  );

  const chat = useChat<AssistantMessage>({
    id: key,
    transport,
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithToolCalls,
    async onToolCall({ toolCall }) {
      if (toolCall.dynamic) return;
      const name = toolCall.toolName;
      if (name !== "start_timer" && name !== "stop_timer") return;
      if (claimed.has(toolCall.toolCallId)) return;
      claimed.add(toolCall.toolCallId);
      const output = await runTimerTool(name, toolCall.input);
      chat.addToolOutput({ tool: name, toolCallId: toolCall.toolCallId, output } as never);
    },
  });

  async function runTimerTool(name: "start_timer" | "stop_timer", input: unknown): Promise<WriteOutcome> {
    const slug = setupRef.current.slug;
    if (name === "start_timer") {
      const parsed = startTimerInput.safeParse(input);
      if (!parsed.success) return { status: "needs_clarification", question: "Which project and task should the timer run on?" };
      const resolved = resolveTimerStart(parsed.data, env());
      if (!resolved.ok) return { status: "needs_clarification", question: resolved.clarify.question, options: resolved.clarify.options };
      const res = await startTimer(slug, { projectId: resolved.value.project.id, taskId: resolved.value.task.id, note: parsed.data.note });
      if (!res.ok) return { status: "refused", error: res.error };
      broadcastTimer(res.stopped ? [res.stopped] : []);
      const where = `${resolved.value.project.clientName} / ${resolved.value.project.name}, ${resolved.value.task.name}`;
      const before = res.stopped ? ` The timer that was running stopped first and logged ${formatDuration(res.stopped.minutes)}.` : "";
      return { status: "done", summary: `Started the timer on ${where}.${before}` };
    }
    const parsed = stopTimerInput.safeParse(input ?? {});
    const res = await stopTimer(slug, parsed.success && parsed.data.note !== undefined ? { note: parsed.data.note } : undefined);
    if (!res.ok) {
      if (res.needsNote) return { status: "needs_clarification", question: "This workspace requires a note. What should the timer's note say?" };
      return { status: "refused", error: res.error };
    }
    broadcastTimer([res.entry]);
    const label = setupRef.current.labels.projects[res.entry.projectId];
    return {
      status: "done",
      summary: `Stopped the timer and logged ${formatDuration(res.entry.minutes)} to ${label ? `${label.clientName} / ${label.name}` : "the project"} on ${DAY.format(new Date(`${res.entry.entryDate}T00:00:00Z`))}.`,
      entryIds: [res.entry.id],
    };
  }

  // Load the stored conversation once, after the first render (storage is not readable on the server).
  const { setMessages, messages, status } = chat;
  useEffect(() => {
    // Local storage is readable only in the browser, so the stored conversation loads after the
    // first render instead of in it; loading it during render would differ from the server's HTML.
    const stored = readStored(key, setup.userId);
    if (stored) {
      setMessages(stored.messages);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- loads browser storage once, after hydration
      setProposals(stored.proposals);
      setChoices(stored.choices ?? {});
      // Tool calls already answered never run again.
      for (const m of stored.messages) for (const p of m.parts) if ("toolCallId" in p && "output" in p && p.output !== undefined) claimed.add(p.toolCallId);
    }
    setOpenState(readOpen());
    setLoaded(true);
  }, [key, setup.userId, setMessages, claimed]);

  // Save after each answer, not on every streamed token.
  useEffect(() => {
    if (!loaded || status === "streaming") return;
    writeStored(key, { userId: setup.userId, messages, proposals, choices });
  }, [key, setup.userId, loaded, messages, proposals, choices, status]);

  const setOpen = useCallback((next: boolean) => {
    setOpenState(next);
    writeOpen(next);
  }, []);
  const toggle = useCallback(() => setOpen(!open), [open, setOpen]);

  // Cmd or Ctrl plus J opens and closes the panel from anywhere in the workspace.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "j") {
        e.preventDefault();
        setOpen(!open);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  const rememberProposal = useCallback((toolCallId: string, proposal: Proposal) => {
    setProposals((all) => ({ ...all, [toolCallId]: proposal }));
  }, []);

  const announce = useCallback(
    (detail: AssistantEntriesDetail) => {
      window.dispatchEvent(new CustomEvent<AssistantEntriesDetail>(ASSISTANT_ENTRIES_EVENT, { detail }));
      router.refresh();
    },
    [router],
  );

  const { stop, sendMessage } = chat;
  const choose = useCallback(
    (option: string, rememberKey?: string) => {
      if (rememberKey) {
        const next = { ...choicesRef.current, [rememberKey]: option };
        choicesRef.current = next;
        setChoices(next);
      }
      void sendMessage({ text: option });
    },
    [sendMessage],
  );

  const refreshProjects = useCallback(async () => {
    const s = setupRef.current;
    const r = await pickerFor(s.slug, s.memberId).catch(() => null);
    if (r?.ok) freshRef.current = { projects: r.projects, labels: r.labels };
    router.refresh();
  }, [router]);

  const newConversation = useCallback(() => {
    void stop();
    setMessages([]);
    setProposals({});
    setChoices({});
    choicesRef.current = {};
    claimed.clear();
    writeStored(key, { userId: setup.userId, messages: [], proposals: {}, choices: {} });
  }, [stop, setMessages, claimed, key, setup.userId]);

  const api: AssistantApi = {
    ...chat,
    setup,
    open,
    setOpen,
    toggle,
    draft,
    setDraft,
    proposals,
    rememberProposal,
    choose,
    claimed,
    env,
    announce,
    newConversation,
    refreshProjects,
  };

  return <AssistantContext.Provider value={api}>{children}</AssistantContext.Provider>;
}
