"use client";

import { isToolUIPart } from "ai";
import type { AssistantMessage } from "@/domain/assistant/messages";
import type { WriteOutcome } from "@/domain/assistant/schemas";
import styles from "./Assistant.module.css";

/** The latest question in a message that offers choices, from a proposal or timer tool's result. */
export function choicesOf(message: AssistantMessage): { options: string[]; remember?: string } | null {
  for (const part of [...message.parts].reverse()) {
    if (!isToolUIPart(part) || part.state !== "output-available") continue;
    const out = part.output as WriteOutcome | undefined;
    if (out?.status === "needs_clarification" && out.options && out.options.length > 0) return { options: out.options, remember: out.remember };
  }
  return null;
}

/** The options of a question as buttons; tapping one sends it as the person's reply. */
export function Choices({
  options,
  remember,
  onChoose,
}: {
  options: string[];
  remember?: string;
  onChoose: (option: string, remember?: string) => void;
}) {
  return (
    <ul className={styles.choices} aria-label="Choices">
      {options.map((option) => (
        <li key={option}>
          <button type="button" className={styles.choice} onClick={() => onChoose(option, remember)}>
            {option}
          </button>
        </li>
      ))}
    </ul>
  );
}
