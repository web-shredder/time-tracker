// What happens when the person presses Confirm on a proposal: the panel calls the same server
// actions the Time screen calls (saveEntry, deleteEntry, copyEntries), so their validation, the
// person's permissions and the month lock apply. The outcome, including a refusal such as
// "This month is closed.", goes back to the model as the tool's result.

import { formatDuration } from "@/domain/duration";
import type { CalendarLink, Proposal } from "@/domain/assistant/resolve";
import type { WriteOutcome } from "@/domain/assistant/schemas";
import type { Entry, Result, SaveEntryInput } from "@/server/time-types";

export type WriteActions = {
  save(input: SaveEntryInput): Promise<Result<{ entry: Entry }>>;
  remove(id: string): Promise<Result>;
  copy(fromDates: string[], toDates: string[]): Promise<Result<{ entries: Entry[]; copied: number; skipped: number }>>;
  /**
   * Logs a new entry from a calendar event, linked to it as the Time screen's one-click log links
   * it (logCalendarEvents), so the event is not suggested again.
   */
  logCalendar(item: { link: CalendarLink; projectId: string; taskId: string; minutes: number; note: string }): Promise<Result<{ entry: Entry }>>;
};

export type Applied = { outcome: WriteOutcome; saved: Entry[]; deletedIds: string[] };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export async function applyProposal(proposal: Proposal, memberId: string, actions: WriteActions): Promise<Applied> {
  const saved: Entry[] = [];
  const deletedIds: string[] = [];

  if (proposal.kind === "create") {
    for (const [i, r] of proposal.rows.entries()) {
      const res = r.calendar
        ? await actions.logCalendar({ link: r.calendar, projectId: r.projectId, taskId: r.taskId, minutes: r.minutes, note: r.note })
        : await actions.save({
            memberId,
            projectId: r.projectId,
            taskId: r.taskId,
            entryDate: r.date,
            minutes: r.minutes,
            note: r.note,
            ...(r.asana ? { asanaTaskGid: r.asana.gid } : {}),
          });
      if (!res.ok) {
        const error = i === 0 ? res.error : `Added ${plural(i, "entry", "entries")} of ${proposal.rows.length}. The next one was refused: ${res.error}`;
        return { outcome: { status: "refused", error }, saved, deletedIds };
      }
      saved.push(res.entry);
    }
    const total = formatDuration(proposal.rows.reduce((s, r) => s + r.minutes, 0));
    const summary = `Added ${plural(saved.length, "entry", "entries")} (${total}). Entry ids: ${saved.map((e) => e.id).join(", ")}.`;
    return { outcome: { status: "done", summary }, saved, deletedIds };
  }

  if (proposal.kind === "change") {
    const a = proposal.after;
    const res = await actions.save({
      id: proposal.entryId,
      memberId,
      projectId: a.projectId,
      taskId: a.taskId,
      entryDate: a.date,
      minutes: a.minutes,
      note: a.note,
    });
    if (!res.ok) return { outcome: { status: "refused", error: res.error }, saved, deletedIds };
    saved.push(res.entry);
    return { outcome: { status: "done", summary: `Changed the entry (id ${res.entry.id}).` }, saved, deletedIds };
  }

  if (proposal.kind === "delete") {
    for (const [i, e] of proposal.entries.entries()) {
      const res = await actions.remove(e.id);
      if (!res.ok) {
        const error = i === 0 ? res.error : `Deleted ${plural(i, "entry", "entries")} of ${proposal.entries.length}. The next one was refused: ${res.error}`;
        return { outcome: { status: "refused", error }, saved, deletedIds };
      }
      deletedIds.push(e.id);
    }
    return { outcome: { status: "done", summary: `Deleted ${plural(deletedIds.length, "entry", "entries")}.` }, saved, deletedIds };
  }

  const res = await actions.copy(proposal.fromDates, proposal.toDates);
  if (!res.ok) return { outcome: { status: "refused", error: res.error }, saved, deletedIds };
  saved.push(...res.entries);
  const skipped = res.skipped > 0 ? ` ${plural(res.skipped, "entry was", "entries were")} skipped because their month is closed.` : "";
  const summary =
    res.copied === 0 && res.skipped === 0 ? "There were no entries to copy." : `Copied ${plural(res.copied, "entry", "entries")}.${skipped}`;
  return { outcome: { status: "done", summary }, saved, deletedIds };
}
