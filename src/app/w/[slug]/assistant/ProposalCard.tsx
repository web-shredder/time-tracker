"use client";

import { useEffect, useState } from "react";
import {
  describeRows,
  resolveChange,
  resolveCopy,
  resolveDelete,
  resolveEntries,
  resolveTimeOff,
  type DraftRow,
  type Proposal,
  type Resolved,
} from "@/domain/assistant/resolve";
import {
  proposeChangeInput,
  proposeCopyInput,
  proposeDeleteInput,
  proposeEntriesInput,
  proposeTimeOffInput,
  type ProposalTool,
  type WriteOutcome,
} from "@/domain/assistant/schemas";
import { formatDuration } from "@/domain/duration";
import { logCalendarEvents } from "@/server/calendar/actions";
import { copyEntries, deleteEntry, listEntries, saveEntry } from "@/server/entries";
import { entryForEdit } from "@/server/reports/actions";
import { Button } from "@/ui/Button";
import { IconCheck, IconOver } from "@/ui/icons";
import { AsanaMark } from "@/ui/AsanaMark";
import { Logo } from "@/ui/Logo";
import { applyProposal } from "./apply";
import { useAssistant } from "./AssistantProvider";
import styles from "./Assistant.module.css";

// A write the Log agent proposed: the exact rows, and Confirm and Cancel. Nothing is written until
// the person presses Confirm. A proposal that does not resolve to exact rows (an unknown project,
// an ambiguous task, a missing note) goes straight back to the agent as a question to ask.

export type ProposalPart = {
  toolName: ProposalTool;
  toolCallId: string;
  state: string;
  input?: unknown;
  output?: unknown;
};

const SHORT = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const dayLabel = (date: string) => SHORT.format(new Date(`${date}T00:00:00Z`));

async function resolvePart(part: ProposalPart, ctx: NonNullable<ReturnType<typeof useAssistant>>): Promise<Resolved<Proposal>> {
  const env = ctx.env();
  const unreadable: Resolved<Proposal> = { ok: false, clarify: { kind: "clarify", question: "The proposal could not be read. Ask the person to say it again." } };
  switch (part.toolName) {
    case "propose_entries": {
      const p = proposeEntriesInput.safeParse(part.input);
      return p.success ? resolveEntries(p.data, env) : unreadable;
    }
    case "propose_time_off": {
      const p = proposeTimeOffInput.safeParse(part.input);
      return p.success ? resolveTimeOff(p.data, env) : unreadable;
    }
    case "propose_change": {
      const p = proposeChangeInput.safeParse(part.input);
      if (!p.success) return unreadable;
      const found = await entryForEdit(ctx.setup.slug, p.data.entryId);
      const entry = found.ok && found.entry.memberId === ctx.setup.memberId ? found.entry : null;
      return resolveChange(p.data, entry, env);
    }
    case "propose_delete": {
      const p = proposeDeleteInput.safeParse(part.input);
      if (!p.success) return unreadable;
      const found = await Promise.all(p.data.entryIds.map((id) => entryForEdit(ctx.setup.slug, id)));
      return resolveDelete(p.data, found.map((f) => (f.ok && f.entry.memberId === ctx.setup.memberId ? f.entry : null)), env);
    }
    case "propose_copy": {
      const p = proposeCopyInput.safeParse(part.input);
      return p.success ? resolveCopy(p.data, env) : unreadable;
    }
  }
}

function Row({ row, struck }: { row: DraftRow; struck?: boolean }) {
  return (
    <li className={styles.row} data-struck={struck ? "" : undefined}>
      <span className={styles.rowDate}>{dayLabel(row.date)}</span>
      <span className={styles.rowMain}>
        <span className={styles.rowProject}>
          <Logo name={row.clientName || row.projectName} src={row.clientLogoUrl} size={16} />
          <span className={styles.truncate}>{row.projectName}</span>
        </span>
        <span className={styles.rowMeta}>{[row.clientName, row.taskName].filter(Boolean).join(", ")}</span>
        {row.note ? <span className={styles.rowNote}>{row.note}</span> : null}
        {row.asana ? (
          <span className={styles.rowAsana}>
            <AsanaMark size={12} label="Asana task" />
            <span>{row.asana.name}</span>
          </span>
        ) : null}
      </span>
      <span className={styles.rowDuration}>{formatDuration(row.minutes)}</span>
    </li>
  );
}

function Rows({ proposal, copyRows }: { proposal: Proposal; copyRows: DraftRow[] | null }) {
  if (proposal.kind === "create") return <ul className={styles.rows}>{proposal.rows.map((r, i) => <Row key={i} row={r} />)}</ul>;
  if (proposal.kind === "delete") return <ul className={styles.rows}>{proposal.entries.map((r) => <Row key={r.id} row={r} struck />)}</ul>;
  if (proposal.kind === "change")
    return (
      <ul className={styles.rows}>
        <li className={styles.rowLabel}>Before</li>
        <Row row={proposal.before} struck />
        <li className={styles.rowLabel}>After</li>
        <Row row={proposal.after} />
      </ul>
    );
  const range = (d: string[]) => (d.length === 1 ? dayLabel(d[0]) : `${dayLabel(d[0])} to ${dayLabel(d[d.length - 1])}`);
  return (
    <>
      <p className={styles.copyLine}>
        From {range(proposal.fromDates)} to {range(proposal.toDates)}
      </p>
      {copyRows && copyRows.length > 0 ? (
        <ul className={styles.rows}>{copyRows.map((r, i) => <Row key={i} row={r} />)}</ul>
      ) : (
        <p className={styles.copyLine}>{copyRows ? "No entries on those days." : "Reading the entries to copy"}</p>
      )}
    </>
  );
}

const TITLE: Record<Proposal["kind"], (p: Proposal) => string> = {
  create: (p) => (p.kind === "create" && p.timeOff ? "Add time off" : p.kind === "create" && p.rows.length > 1 ? `Add ${p.rows.length} entries` : "Add entry"),
  change: () => "Change entry",
  delete: (p) => (p.kind === "delete" && p.entries.length > 1 ? `Delete ${p.entries.length} entries` : "Delete entry"),
  copy: (p) => (p.kind === "copy" && p.span === "week" ? "Copy a week" : "Copy a day"),
};

export function ProposalCard({ part }: { part: ProposalPart }) {
  const ctx = useAssistant();
  const [busy, setBusy] = useState(false);
  const [copyRows, setCopyRows] = useState<DraftRow[] | null>(null);
  const proposal = ctx?.proposals[part.toolCallId] ?? null;
  const outcome = part.state === "output-available" ? (part.output as WriteOutcome | undefined) : undefined;

  // Resolve the model's input into exact rows once; a question goes straight back to the agent.
  useEffect(() => {
    if (!ctx || part.state !== "input-available" || proposal || ctx.claimed.has(part.toolCallId)) return;
    ctx.claimed.add(part.toolCallId);
    void resolvePart(part, ctx).then((r) => {
      if (r.ok) ctx.rememberProposal(part.toolCallId, r.value);
      else
        ctx.addToolOutput({
          tool: part.toolName,
          toolCallId: part.toolCallId,
          output: { status: "needs_clarification", question: r.clarify.question, options: r.clarify.options, remember: r.clarify.remember },
        } as never);
    });
  }, [ctx, part, proposal]);

  // A copy shows the entries it would copy.
  useEffect(() => {
    if (!ctx || proposal?.kind !== "copy" || copyRows) return;
    const env = ctx.env();
    void listEntries(ctx.setup.slug, ctx.setup.memberId, proposal.fromDates[0], proposal.fromDates[proposal.fromDates.length - 1]).then((r) => {
      if (!r.ok) return setCopyRows([]);
      setCopyRows(
        r.entries.map((e) => {
          const label = env.labels?.projects[e.projectId];
          return {
            date: e.entryDate,
            projectId: e.projectId,
            projectName: label?.name ?? "Project",
            clientName: label?.clientName ?? "",
            clientLogoUrl: label?.clientLogoUrl ?? null,
            color: label?.color ?? 5,
            taskId: e.taskId,
            taskName: env.labels?.tasks[e.taskId] ?? "Task",
            minutes: e.minutes,
            note: e.note,
          };
        }),
      );
    });
  }, [ctx, proposal, copyRows]);

  if (!ctx) return null;
  if (outcome?.status === "needs_clarification") return null;

  const finish = (output: WriteOutcome) =>
    ctx.addToolOutput({ tool: part.toolName, toolCallId: part.toolCallId, output } as never);

  async function confirm() {
    if (!ctx || !proposal || busy) return;
    setBusy(true);
    const slug = ctx.setup.slug;
    const memberId = ctx.setup.memberId;
    const applied = await applyProposal(proposal, memberId, {
      save: (input) => saveEntry(slug, input, { source: "assistant" }),
      remove: (id) => deleteEntry(slug, id),
      copy: (from, to) => copyEntries(slug, memberId, from, to, { source: "assistant" }),
      logCalendar: async ({ link, projectId, taskId, minutes, note }) => {
        const r = await logCalendarEvents(
          slug,
          [{ calendarId: link.calendarId, eventId: link.eventId, projectId, taskId, minutes, note, expected: { startsAt: link.startsAt, endsAt: link.endsAt } }],
          { source: "assistant" },
        );
        if (!r.ok) return r;
        const one = r.results[0];
        return one?.ok ? { ok: true, entry: one.entry } : { ok: false, error: one?.error ?? "The entry could not be added." };
      },
    });
    if (applied.saved.length > 0 || applied.deletedIds.length > 0) ctx.announce({ saved: applied.saved, deletedIds: applied.deletedIds });
    setBusy(false);
    void finish(applied.outcome);
  }

  if (!proposal) {
    if (outcome) return <p className={styles.result}>{outcome.status === "done" ? outcome.summary : outcome.status === "refused" ? outcome.error : "Cancelled."}</p>;
    return <p className={styles.status}>Preparing the changes</p>;
  }

  const pending = part.state === "input-available";
  const label = TITLE[proposal.kind](proposal);
  const total = proposal.kind === "create" ? formatDuration(proposal.rows.reduce((s, r) => s + r.minutes, 0)) : null;

  return (
    <section className={styles.proposal} aria-label={label} data-state={outcome?.status ?? "pending"}>
      <header className={styles.proposalHead}>
        <span className={styles.proposalTitle}>{label}</span>
        {total && proposal.kind === "create" && proposal.rows.length > 1 ? <span className={styles.proposalTotal}>{total}</span> : null}
      </header>
      <Rows proposal={proposal} copyRows={copyRows} />
      {pending ? (
        <footer className={styles.proposalActions}>
          <Button variant="highlight" size="sm" onClick={confirm} loading={busy} icon={<IconCheck size={14} />}>
            Confirm
          </Button>
          <Button variant="quiet" size="sm" disabled={busy} onClick={() => void finish({ status: "cancelled" })}>
            Cancel
          </Button>
        </footer>
      ) : outcome ? (
        <p className={styles.proposalOutcome} data-status={outcome.status}>
          {outcome.status === "done" ? (
            <>
              <IconCheck size={14} />
              {proposal.kind === "create"
                ? proposal.timeOff
                  ? "Time off added"
                  : proposal.rows.length > 1
                    ? "Entries added"
                    : "Entry added"
                : proposal.kind === "change"
                  ? "Entry changed"
                  : proposal.kind === "delete"
                    ? proposal.entries.length > 1
                      ? "Entries deleted"
                      : "Entry deleted"
                    : "Entries copied"}
            </>
          ) : outcome.status === "refused" ? (
            <>
              <IconOver size={14} />
              {outcome.error}
            </>
          ) : (
            "Cancelled"
          )}
        </p>
      ) : null}
    </section>
  );
}

/** For tests and logs: a proposal in one line. */
export function proposalLine(p: Proposal): string {
  if (p.kind === "create") return describeRows(p.rows);
  if (p.kind === "delete") return describeRows(p.entries);
  if (p.kind === "change") return `change ${p.entryId}`;
  return `copy ${p.fromDates[0]} to ${p.toDates[0]}`;
}
