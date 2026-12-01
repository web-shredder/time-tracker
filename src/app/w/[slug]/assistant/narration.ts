// Text a model writes before a read in the same step ("I'll look up the projects first") says what
// it will do next. The panel shows that read as a status line instead, so the text is not shown.
// Text before a proposal or a timer call stays: Log writes the answer to a question there.

import { MANAGE_PROPOSAL_TOOLS } from "@/domain/assistant/manage-schemas";
import { PROPOSAL_TOOLS } from "@/domain/assistant/schemas";

const WRITE_TOOLS = new Set<string>([...PROPOSAL_TOOLS, ...MANAGE_PROPOSAL_TOOLS, "start_timer", "stop_timer"]);

type Part = { type: string };

function toolName(part: Part): string | null {
  if (part.type === "dynamic-tool") return (part as { toolName?: string }).toolName ?? null;
  return part.type.startsWith("tool-") ? part.type.slice(5) : null;
}

/** The indexes of text parts followed by a read tool later in the same step. */
export function narrationParts(parts: Part[]): Set<number> {
  const hidden = new Set<number>();
  let pending: number[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.type === "step-start") {
      pending = [];
      continue;
    }
    if (p.type === "text") {
      pending.push(i);
      continue;
    }
    const name = toolName(p);
    if (name === null) continue;
    if (!WRITE_TOOLS.has(name)) for (const t of pending) hidden.add(t);
    pending = [];
  }
  return hidden;
}
