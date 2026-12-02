"use client";

import { isToolUIPart, getToolName } from "ai";
import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, type FormEvent, type KeyboardEvent } from "react";
import type { AssistantMessage } from "@/domain/assistant/messages";
import { AGENT_LABELS, LIMIT_MESSAGE } from "@/domain/assistant/messages";
import { MANAGE_PROPOSAL_TOOLS, type ManageProposalTool } from "@/domain/assistant/manage-schemas";
import { PROPOSAL_TOOLS, type ProposalTool, type WriteOutcome } from "@/domain/assistant/schemas";
import { IconButton } from "@/ui/IconButton";
import { IconAssistant, IconClose, IconNewConversation, IconSend, IconStop, IconTimer } from "@/ui/icons";
import { useDemo } from "../_demo/DemoContext";
import { useAssistant, type AssistantSetup } from "./AssistantProvider";
import { Markdown } from "./Markdown";
import { ManageProposalCard } from "./ManageProposalCard";
import { ProposalCard } from "./ProposalCard";
import { screenOf } from "./screen";
import { toolStatus } from "./status";
import styles from "./Assistant.module.css";
import { Choices, choicesOf } from "./Choices";
import { narrationParts } from "./narration";

// The assistant panel: docked on the right of wide screens, a full-height sheet on phones.

/** Example requests for the empty panel, by the screen the person is on and their role. */
export function examples(setup: AssistantSetup, route: string): string[] {
  const recent = setup.recentProject;
  const add = recent ? `Add 1:30 to ${recent} today` : "Add 1:30 to a project today";
  const manages = setup.role !== "member";
  const admin = setup.role === "owner" || setup.role === "admin";
  if (route === "projects" && manages) {
    return ["Add a retainer for a new client", "Which projects had no time this month?", "Make a client inactive", add];
  }
  if (route === "project" && manages) {
    return ["How many hours are left on this project this month?", "Add a person to this project", "Change this retainer to 30 hours from next month", add];
  }
  if (route === "clients" && manages) {
    return ["Add a client with a retainer", "Which clients had no time this month?", "Make a client inactive", "Add a project for a client"];
  }
  if (route === "team" && admin) {
    return ["Invite a person as a member", "Who has hours left this week?", "Who logged less than half their capacity last week?", add];
  }
  if (admin) {
    return ["Which retainers are over their hours this month?", "Who has hours left this week?", add, "What did I log last week?"];
  }
  if (setup.role === "manager") {
    return ["Which of my retainers are over their hours this month?", add, "What did I log last week?", "Put in time off tomorrow"];
  }
  return [add, "What did I log last week?", "Put in time off tomorrow", "How many billable hours did I log this month?"];
}

type Part = AssistantMessage["parts"][number];

function TimerLine({ part }: { part: Part }) {
  if (!isToolUIPart(part)) return null;
  const name = getToolName(part);
  if (part.state !== "output-available") return <p className={styles.status}>{toolStatus(name, part.input)}</p>;
  const out = part.output as WriteOutcome;
  if (out.status === "needs_clarification") return null;
  return (
    <p className={styles.timerLine} data-status={out.status}>
      <IconTimer size={14} />
      <span>{out.status === "done" ? out.summary : out.status === "refused" ? out.error : "Cancelled"}</span>
    </p>
  );
}

function AssistantText({
  message,
  slug,
  live,
  onChoose,
}: {
  message: AssistantMessage;
  slug: string;
  live: boolean;
  /** Set on the newest answer while the panel is idle: choices offered in it can be tapped. */
  onChoose?: (option: string, remember?: string) => void;
}) {
  const parts = message.parts;
  const choices = onChoose ? choicesOf(message) : null;
  const narration = narrationParts(parts);
  // While an answer streams, show only the latest unfinished read as a quiet status line.
  const lastRead = live
    ? [...parts].reverse().find((p) => isToolUIPart(p) && p.state !== "output-available" && p.state !== "output-error")
    : undefined;
  return (
    <div className={styles.answer}>
      {message.metadata?.agent ? (
        <span className={styles.agent} data-agent={message.metadata.agent}>
          {AGENT_LABELS[message.metadata.agent]}
        </span>
      ) : null}
      {parts.map((part, i) => {
        if (part.type === "text") return part.text.trim() && !narration.has(i) ? <Markdown key={i} text={part.text} slug={slug} /> : null;
        if (!isToolUIPart(part)) return null;
        const name = getToolName(part);
        if ((PROPOSAL_TOOLS as readonly string[]).includes(name)) {
          return (
            <ProposalCard
              key={part.toolCallId}
              part={{ toolName: name as ProposalTool, toolCallId: part.toolCallId, state: part.state, input: part.input, output: "output" in part ? part.output : undefined }}
            />
          );
        }
        if ((MANAGE_PROPOSAL_TOOLS as readonly string[]).includes(name)) {
          return (
            <ManageProposalCard
              key={part.toolCallId}
              part={{ toolName: name as ManageProposalTool, toolCallId: part.toolCallId, state: part.state, input: part.input, output: "output" in part ? part.output : undefined }}
            />
          );
        }
        if (name === "start_timer" || name === "stop_timer") return <TimerLine key={part.toolCallId} part={part} />;
        if (part === lastRead) return <p key={part.toolCallId} className={styles.status}>{toolStatus(name, part.input)}</p>;
        return null;
      })}
      {choices && onChoose ? <Choices options={choices.options} remember={choices.remember} onChoose={onChoose} /> : null}
    </div>
  );
}


export function AssistantPanel() {
  const a = useAssistant();
  const demo = useDemo();
  const pathname = usePathname() ?? "";
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const open = a?.open ?? false;

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  // Keep the newest message in view as an answer streams.
  const messageCount = a?.messages.length ?? 0;
  const lastLength = JSON.stringify(a?.messages.at(-1)?.parts ?? []).length;
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messageCount, lastLength, open]);

  if (!a || !a.open) return null;
  if (demo) return <DemoAssistant onClose={() => a.setOpen(false)} />;
  const { messages, status, error, setup } = a;
  const busy = status === "submitted" || status === "streaming";

  function send(text: string) {
    if (!a) return;
    const t = text.trim();
    if (!t || busy) return;
    void a.sendMessage({ text: t });
    a.setDraft("");
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    send(a?.draft ?? "");
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send(a?.draft ?? "");
    }
    if (e.key === "Escape") a?.setOpen(false);
  }

  const last = messages.at(-1);
  const waiting = status === "submitted" || (status === "streaming" && last?.role === "assistant" && last.parts.every((p) => p.type === "step-start"));

  return (
    <aside className={styles.panel} aria-label="Assistant" data-assistant-panel="">
      <header className={styles.head}>
        <h2 className={styles.title}>
          <IconAssistant className={styles.titleIcon} />
          Assistant
        </h2>
        <div className={styles.headActions}>
          <IconButton label="New conversation" icon={<IconNewConversation />} size="sm" onClick={() => {
              a.newConversation();
              // Focus moves to the message box, so the button's tooltip does not stay open.
              inputRef.current?.focus();
            }} disabled={messages.length === 0} tooltipSide="bottom" />
          <IconButton label="Close assistant" icon={<IconClose />} size="sm" onClick={() => a.setOpen(false)} tooltipSide="bottom" />
        </div>
      </header>

      <div className={styles.scroll} ref={scrollRef}>
        {messages.length === 0 ? (
          <div className={styles.empty}>
            <p className={styles.emptyText}>
              {setup.role === "member"
                ? "Log entries, put in time off and run the timer, or ask about hours and capacity. Changes wait for your Confirm."
                : "Log entries, create and change clients and projects, or ask about hours, retainers and capacity. Changes wait for your Confirm."}
            </p>
            <ul className={styles.examples}>
              {examples(setup, screenOf(pathname, "", setup.slug).route).map((ex) => (
                <li key={ex}>
                  <button type="button" className={styles.example} onClick={() => send(ex)}>
                    {ex}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <ol className={styles.thread}>
            {messages.map((m, i) =>
              m.role === "user" ? (
                <li key={m.id} className={styles.question}>
                  {m.parts.map((p, j) => (p.type === "text" ? <span key={j}>{p.text}</span> : null))}
                </li>
              ) : (
                <li key={m.id}>
                  <AssistantText
                    message={m}
                    slug={setup.slug}
                    live={busy && i === messages.length - 1}
                    onChoose={!busy && i === messages.length - 1 ? a.choose : undefined}
                  />
                </li>
              ),
            )}
            {waiting ? (
              <li>
                <p className={styles.status}>Reading your request</p>
              </li>
            ) : null}
            {error ? (
              <li className={styles.error} role="alert">
                <span>{error.message || "The assistant could not answer. Try again."}</span>
                {error.message === LIMIT_MESSAGE ? null : (
                  <button type="button" className={styles.retry} onClick={() => void a.regenerate()}>
                    Try again
                  </button>
                )}
              </li>
            ) : null}
          </ol>
        )}
      </div>

      <form className={styles.composer} onSubmit={onSubmit}>
        <textarea
          ref={inputRef}
          className={styles.input}
          value={a.draft}
          onChange={(e) => a.setDraft(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Log time or ask a question"
          aria-label="Message"
          rows={1}
          maxLength={4000}
        />
        {busy ? (
          <IconButton label="Stop" icon={<IconStop size={14} />} size="sm" variant="secondary" onClick={() => void a.stop()} />
        ) : (
          <IconButton label="Send" icon={<IconSend />} size="sm" variant="primary" type="submit" disabled={a.draft.trim() === ""} />
        )}
      </form>
    </aside>
  );
}

/** The public demo: the assistant is shown, but it sends nothing, because every answer costs money. */
function DemoAssistant({ onClose }: { onClose: () => void }) {
  return (
    <aside className={styles.panel} aria-label="Assistant" data-assistant-panel="">
      <header className={styles.head}>
        <h2 className={styles.title}>
          <IconAssistant className={styles.titleIcon} />
          Assistant
        </h2>
        <div className={styles.headActions}>
          <IconButton label="Close assistant" icon={<IconClose />} size="sm" onClick={onClose} tooltipSide="bottom" />
        </div>
      </header>
      <div className={styles.scroll}>
        <div className={styles.empty}>
          <p className={styles.emptyText}>The assistant is off in the demo, because each answer costs money. Sign in to use it in your own workspace.</p>
        </div>
      </div>
      <form className={styles.composer} onSubmit={(e) => e.preventDefault()}>
        <textarea className={styles.input} placeholder="Off in the demo" aria-label="Message" rows={1} disabled title="The assistant is off in the demo." />
        <IconButton label="Send" icon={<IconSend />} size="sm" variant="primary" type="submit" disabled />
      </form>
    </aside>
  );
}
