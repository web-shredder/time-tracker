// @vitest-environment jsdom
// The task choices the panel shows when time off has several tasks: one button per task, and a
// tap sends that task with the key that remembers it for the rest of the conversation.
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveTimeOff } from "@/domain/assistant/resolve";
import { proposeTimeOffInput } from "@/domain/assistant/schemas";
import type { AssistantMessage } from "@/domain/assistant/messages";


const { Choices, choicesOf } = await import("./Choices");

afterEach(cleanup);

const timeOff = {
  id: "p6",
  name: "Time off",
  clientName: "Example Client",
  type: "time_off",
  tasks: [
    { id: "t1", name: "Vacation" },
    { id: "t2", name: "Sick leave" },
    { id: "t3", name: "Holiday" },
  ],
};

describe("time off task choices", () => {
  it("shows a button per task and sends the tapped task with its remember key", async () => {
    const input = proposeTimeOffInput.parse({ dates: ["2026-11-27"], duration: "8:00" });
    const r = resolveTimeOff(input, { projects: [timeOff] as never, today: "2026-11-30", weekStartsOn: 1, notesRequired: false });
    if (r.ok) throw new Error("Expected a question");
    const message = {
      id: "a1",
      role: "assistant",
      metadata: { agent: "log" },
      parts: [
        { type: "step-start" },
        {
          type: "tool-propose_time_off",
          toolCallId: "c1",
          state: "output-available",
          input,
          output: { status: "needs_clarification", question: r.clarify.question, options: r.clarify.options, remember: r.clarify.remember },
        },
      ],
    } as unknown as AssistantMessage;

    const choices = choicesOf(message);
    expect(choices).toEqual({ options: ["Vacation", "Sick leave", "Holiday"], remember: "timeOffTask:p6" });

    const onChoose = vi.fn();
    render(<Choices options={choices!.options} remember={choices!.remember} onChoose={onChoose} />);
    const list = screen.getByRole("list", { name: "Choices" });
    expect(within(list).getAllByRole("button").map((b) => b.textContent)).toEqual(["Vacation", "Sick leave", "Holiday"]);
    await userEvent.setup().click(screen.getByRole("button", { name: "Sick leave" }));
    expect(onChoose).toHaveBeenCalledWith("Sick leave", "timeOffTask:p6");
  });

  it("offers no buttons when the question has no options", () => {
    const message = {
      id: "a2",
      role: "assistant",
      parts: [{ type: "tool-propose_time_off", toolCallId: "c2", state: "output-available", output: { status: "needs_clarification", question: "Which dates?" } }],
    } as unknown as AssistantMessage;
    expect(choicesOf(message)).toBeNull();
  });
});
