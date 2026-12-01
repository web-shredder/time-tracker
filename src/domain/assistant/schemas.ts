// Input schemas of the Log agent's write tools. These tools have no server code: the model's call
// goes to the panel, which shows the proposal and writes only after the person presses Confirm
// (or, for the timer, runs at once). The same schemas check the call in the panel.

import { z } from "zod";

const day = z
  .string()
  .min(1)
  .max(40)
  .describe('A date as YYYY-MM-DD, or "today", "yesterday", "tomorrow", "N days ago", "monday" (this week), "last friday", "next monday".');
const project = z
  .string()
  .min(1)
  .max(200)
  .describe("The project's id from list_projects, or its exact name as list_projects shows it.");
const task = z.string().min(1).max(200).describe("The task's id or exact name from the project's tasks in list_projects.");
const duration = z.string().min(1).max(20).describe('Hours and minutes, like "1:30", "1.5", "2h" or "45m".');
const note = z.string().max(2000).describe("The entry's note, in the person's words.");
const entryId = z.string().uuid().describe("An entry id from find_entries.");

/** The calendar event an entry is logged from, copied from calendar_suggestions. */
export const calendarEventRef = z
  .object({
    calendar_id: z.string().min(1).max(300),
    event_id: z.string().min(1).max(300),
    starts_at: z.string().min(1).max(40),
    ends_at: z.string().min(1).max(40),
  })
  .describe("Only for an entry logged from a calendar_suggestions event: that event's calendar_event, copied exactly.");

/** An Asana task to attach to a new entry, copied from asana_tasks. The server checks it is linked to the project. */
export const asanaTaskRef = z
  .object({ gid: z.string().regex(/^[0-9]{1,30}$/), name: z.string().min(1).max(1000) })
  .describe("Only when the person names an Asana task: that task's gid and name from asana_tasks, copied exactly.");

export const proposeEntriesInput = z.object({
  entries: z
    .array(z.object({ date: day, project, task, duration, note: note.optional(), calendar_event: calendarEventRef.optional(), asana_task: asanaTaskRef.optional() }))
    .min(1)
    .max(20),
});

export const proposeChangeInput = z.object({
  entryId,
  date: day.optional(),
  project: project.optional(),
  task: task.optional(),
  duration: duration.optional(),
  note: note.optional(),
});

export const proposeDeleteInput = z.object({ entryIds: z.array(entryId).min(1).max(20) });

export const proposeTimeOffInput = z.object({
  dates: z.array(day).min(1).max(20),
  duration: duration.describe("Time off per day. Use the person's daily capacity unless they give a length."),
  project: project.optional().describe("Only when the workspace has more than one time off project."),
  task: task.optional(),
  note: note.optional(),
});

export const proposeCopyInput = z.object({
  span: z.enum(["day", "week"]),
  from: day.describe("A day in the day or week to copy from."),
  to: day.describe("A day in the day or week to copy to."),
});

export const startTimerInput = z.object({ project, task, note: note.optional() });
export const stopTimerInput = z.object({ note: note.optional().describe("Replaces the timer's note when given.") });

export type ProposeEntriesInput = z.infer<typeof proposeEntriesInput>;
export type ProposeChangeInput = z.infer<typeof proposeChangeInput>;
export type ProposeDeleteInput = z.infer<typeof proposeDeleteInput>;
export type ProposeTimeOffInput = z.infer<typeof proposeTimeOffInput>;
export type ProposeCopyInput = z.infer<typeof proposeCopyInput>;
export type StartTimerInput = z.infer<typeof startTimerInput>;
export type StopTimerInput = z.infer<typeof stopTimerInput>;

/** The write tools that wait for the person's Confirm. */
export const PROPOSAL_TOOLS = ["propose_entries", "propose_change", "propose_delete", "propose_time_off", "propose_copy"] as const;
export type ProposalTool = (typeof PROPOSAL_TOOLS)[number];

/** The write tools that run in the panel at once. */
export const TIMER_TOOLS = ["start_timer", "stop_timer"] as const;
export type TimerTool = (typeof TIMER_TOOLS)[number];

/** What the panel sends back to the model as a write tool's result. */
export type WriteOutcome =
  | { status: "done"; summary: string; /** The entries written, for a later change or delete. */ entryIds?: string[] }
  | { status: "refused"; error: string }
  | { status: "cancelled" }
  | { status: "needs_clarification"; question: string; options?: string[]; remember?: string };
