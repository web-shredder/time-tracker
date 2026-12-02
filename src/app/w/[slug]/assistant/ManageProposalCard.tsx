"use client";

import { useEffect, useState, type ReactNode } from "react";
import {
  dollarsText,
  monthText,
  resolveClient,
  resolveBilling,
  resolveExpense,
  resolveInvoice,
  resolveClientParent,
  resolveClientStatus,
  resolveContract,
  resolveInvite,
  resolveProject,
  resolveProjectChange,
  resolveProjectGroup,
  resolveProjectTeam,
  resolveTeam,
  TYPE_WORDS,
  type ManageProposal,
  type ManageResolved,
} from "@/domain/assistant/manage-resolve";
import {
  proposeClientInput,
  proposeBillingInput,
  proposeExpenseInput,
  proposeInvoiceInput,
  proposeClientParentInput,
  proposeClientStatusInput,
  proposeContractInput,
  proposeInviteInput,
  proposeProjectChangeInput,
  proposeProjectGroupInput,
  proposeProjectInput,
  proposeProjectTeamInput,
  proposeTeamInput,
  type ManageProposalTool,
} from "@/domain/assistant/manage-schemas";
import type { WriteOutcome } from "@/domain/assistant/schemas";
import { manageLookup } from "@/server/manage";
import { Avatar } from "@/ui/Avatar";
import { Button } from "@/ui/Button";
import { IconCheck, IconOver } from "@/ui/icons";
import { Logo } from "@/ui/Logo";
import { useAssistant } from "./AssistantProvider";
import { applyManage } from "./manage-apply";
import styles from "./Assistant.module.css";

// A change the Manage agent proposed: the exact records and values, with Confirm and Cancel.
// Nothing is written until the person presses Confirm. A name that matches no record or several,
// or a missing detail, goes straight back to the agent as a question; a change the person's role
// cannot make goes back as a refusal.

export type ManagePart = { toolName: ManageProposalTool; toolCallId: string; state: string; input?: unknown; output?: unknown };

const ROLE_WORDS: Record<string, string> = { owner: "Owner", admin: "Admin", manager: "Manager", member: "Member" };
const RENEWAL_WORDS = { auto: "Renews automatically", manual: "Renewed by agreement", none: "Does not renew" } as const;

async function resolvePart(part: ManagePart, slug: string): Promise<ManageResolved> {
  const unreadable: ManageResolved = { ok: false, clarify: { question: "The proposal could not be read. Ask the person to say it again." } };
  const r = await manageLookup(slug).catch(() => null);
  if (!r || !r.ok) return { ok: false, refused: r && !r.ok ? r.error : "Could not reach the server. Try again." };
  const l = r.lookup;
  switch (part.toolName) {
    case "propose_client": {
      const p = proposeClientInput.safeParse(part.input);
      return p.success ? resolveClient(p.data, l) : unreadable;
    }
    case "propose_project": {
      const p = proposeProjectInput.safeParse(part.input);
      return p.success ? resolveProject(p.data, l) : unreadable;
    }
    case "propose_project_change": {
      const p = proposeProjectChangeInput.safeParse(part.input);
      return p.success ? resolveProjectChange(p.data, l) : unreadable;
    }
    case "propose_client_status": {
      const p = proposeClientStatusInput.safeParse(part.input);
      return p.success ? resolveClientStatus(p.data, l) : unreadable;
    }
    case "propose_invite": {
      const p = proposeInviteInput.safeParse(part.input);
      return p.success ? resolveInvite(p.data, l) : unreadable;
    }
    case "propose_contract": {
      const p = proposeContractInput.safeParse(part.input);
      return p.success ? resolveContract(p.data, l) : unreadable;
    }
    case "propose_team": {
      const p = proposeTeamInput.safeParse(part.input);
      return p.success ? resolveTeam(p.data, l) : unreadable;
    }
    case "propose_project_team": {
      const p = proposeProjectTeamInput.safeParse(part.input);
      return p.success ? resolveProjectTeam(p.data, l) : unreadable;
    }
    case "propose_project_group": {
      const p = proposeProjectGroupInput.safeParse(part.input);
      return p.success ? resolveProjectGroup(p.data, l) : unreadable;
    }
    case "propose_client_parent": {
      const p = proposeClientParentInput.safeParse(part.input);
      return p.success ? resolveClientParent(p.data, l) : unreadable;
    }
    case "propose_billing": {
      const p = proposeBillingInput.safeParse(part.input);
      return p.success ? resolveBilling(p.data, l) : unreadable;
    }
    case "propose_expense": {
      const p = proposeExpenseInput.safeParse(part.input);
      return p.success ? resolveExpense(p.data, l) : unreadable;
    }
    case "propose_invoice": {
      const p = proposeInvoiceInput.safeParse(part.input);
      return p.success ? resolveInvoice(p.data, l) : unreadable;
    }
  }
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.fact}>
      <dt className={styles.factLabel}>{label}</dt>
      <dd className={styles.factValue}>{children}</dd>
    </div>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const hours = (m: number) => `${Math.round((m / 60) * 100) / 100}`;

function title(p: ManageProposal): string {
  switch (p.kind) {
    case "client":
      return "New client";
    case "project":
      return "id" in p.client ? "New project" : "New client and project";
    case "change":
      return p.archive === true ? "Archive project" : p.archive === false ? "Restore project" : "Change project";
    case "billing":
      return "Record billed amount";
    case "expense":
      return "Add expense";
    case "invoice":
      return "Draft invoice";
    case "clientStatus":
      return p.active ? "Make client active" : "Make client inactive";
    case "invite":
      return "Invite person";
    case "contract":
      return "Add contract";
    case "team":
      return "New team";
    case "projectTeam":
      return p.remove ? "Remove team from project" : "Add team to project";
    case "projectGroup":
      return p.group ? "Add projects to group" : "New project group";
    case "clientParent":
      return p.parent ? "Set parent client" : "Clear parent client";
  }
}

function Facts({ p }: { p: ManageProposal }) {
  switch (p.kind) {
    case "client":
      return (
        <dl className={styles.facts}>
          <Line label="Client">{p.name}</Line>
          {p.website ? <Line label="Website">{p.website}</Line> : null}
        </dl>
      );
    case "project":
      return (
        <dl className={styles.facts}>
          <Line label="Client">
            {"id" in p.client ? (
              <span className={styles.factMark}>
                <Logo name={p.client.name} src={p.client.logoUrl} size={16} />
                {p.client.name}
              </span>
            ) : (
              <span>
                {p.client.newName} <span className={styles.factNote}>new{p.client.website ? `, ${p.client.website}` : ""}</span>
              </span>
            )}
          </Line>
          <Line label="Project">{p.name}</Line>
          <Line label="Type">{TYPE_WORDS[p.type]}</Line>
          {p.terms ? (
            <Line label="Terms">
              {hours(p.terms.monthlyMinutes)} hours and {p.terms.monthlyFeeCents !== null ? dollarsText(p.terms.monthlyFeeCents) : "no fee"} a month from{" "}
              {monthText(p.terms.startMonth)}
              {p.terms.rolloverMonths ? `, rollover ${plural(p.terms.rolloverMonths, "month", "months")}` : ""}
            </Line>
          ) : null}
          {p.feeCents !== null ? <Line label={p.type === "hourly" ? "Cap" : "Total fee"}>{dollarsText(p.feeCents)}</Line> : null}
          {p.budgetMinutes !== null ? <Line label="Hours budget">{hours(p.budgetMinutes)} hours</Line> : null}
          {p.startsOn || p.endsOn ? <Line label="Dates">{[p.startsOn ?? "Open", p.endsOn ?? "Open"].join(" to ")}</Line> : null}
          {p.rateCents !== null ? <Line label="Project rate">{dollarsText(p.rateCents)} an hour</Line> : null}
          <Line label="People">
            {p.people.length ? (
              <span className={styles.factPeople}>
                {p.people.map((x) => (
                  <span key={x.id} className={styles.factMark}>
                    <Avatar name={x.name} src={x.avatarUrl} size={20} />
                    {x.name}
                    {x.manager ? <span className={styles.factNote}>manager</span> : null}
                  </span>
                ))}
              </span>
            ) : (
              "None"
            )}
          </Line>
          <Line label="Tasks">The standard list</Line>
          {p.contract ? (
            <Line label="Contract">
              {p.contract.endsOn ? `Ends ${p.contract.endsOn}, ` : "No end date, "}
              {RENEWAL_WORDS[p.contract.renewal].toLowerCase()}, notice {p.contract.noticeDays} days
            </Line>
          ) : null}
        </dl>
      );
    case "change":
      return (
        <dl className={styles.facts}>
          <Line label="Project">
            {p.project.clientName} / {p.project.name}
          </Line>
          {p.rename ? <Line label="New name">{p.rename}</Line> : null}
          {p.type ? (
            <Line label="Type">
              {TYPE_WORDS[p.project.type]} to {TYPE_WORDS[p.type]}
            </Line>
          ) : null}
          {p.terms ? (
            <Line label="New terms">
              {hours(p.terms.monthlyMinutes)} hours and {p.terms.monthlyFeeCents !== null ? dollarsText(p.terms.monthlyFeeCents) : "no fee"} a month from{" "}
              {monthText(p.terms.startMonth)}
            </Line>
          ) : null}
          {p.add.length ? <Line label="Add">{p.add.map((x) => `${x.name}${x.manager ? " (manager)" : ""}`).join(", ")}</Line> : null}
          {p.remove.length ? <Line label="Remove">{p.remove.map((x) => x.name).join(", ")}</Line> : null}
          {p.rateCents !== null ? <Line label="Project rate">{dollarsText(p.rateCents)} an hour</Line> : null}
          {p.budget?.feeCents !== undefined ? <Line label={(p.type ?? p.project.type) === "hourly" ? "Cap" : "Total fee"}>{dollarsText(p.budget.feeCents)}</Line> : null}
          {p.budget?.budgetMinutes !== undefined ? <Line label="Hours budget">{hours(p.budget.budgetMinutes)} hours</Line> : null}
          {p.budget?.startsOn ? <Line label="Start date">{p.budget.startsOn}</Line> : null}
          {p.budget?.endsOn ? <Line label="End date">{p.budget.endsOn}</Line> : null}
        </dl>
      );
    case "expense":
      return (
        <dl className={styles.facts}>
          <Line label="Project">
            {p.project.clientName} / {p.project.name}
          </Line>
          <Line label="Category">{p.category}</Line>
          <Line label="Date">{p.date}</Line>
          <Line label={p.cents !== null ? "Amount" : "Units"}>{p.cents !== null ? dollarsText(p.cents) : p.units}</Line>
          {p.notes ? <Line label="Notes">{p.notes}</Line> : null}
        </dl>
      );
    case "invoice":
      return (
        <dl className={styles.facts}>
          <Line label="Client">{p.client.name}</Line>
          <Line label="Work from">{p.from}</Line>
          <Line label="Work to">{p.to}</Line>
          <Line label="Sending">Not sent. The draft opens on the Invoices screen.</Line>
        </dl>
      );
    case "billing":
      return (
        <dl className={styles.facts}>
          <Line label="Project">
            {p.project.clientName} / {p.project.name}
          </Line>
          <Line label="Month">{monthText(p.month)}</Line>
          <Line label="Billed">{dollarsText(p.cents)}</Line>
          {p.note ? <Line label="Note">{p.note}</Line> : null}
        </dl>
      );
    case "clientStatus":
      return (
        <dl className={styles.facts}>
          <Line label="Client">
            <span className={styles.factMark}>
              <Logo name={p.client.name} src={p.client.logoUrl} size={16} />
              {p.client.name}
            </span>
          </Line>
          <Line label="Projects">
            {p.projects === 0
              ? `No projects ${p.active ? "to restore" : "to archive"}`
              : `${plural(p.projects, "project", "projects")} will be ${p.active ? "restored" : "archived"}`}
          </Line>
        </dl>
      );
    case "invite":
      return (
        <dl className={styles.facts}>
          <Line label="Name">{p.name}</Line>
          <Line label="Email">{p.email}</Line>
          <Line label="Role">{ROLE_WORDS[p.role]}</Line>
        </dl>
      );
    case "contract":
      return (
        <dl className={styles.facts}>
          <Line label="Project">
            {p.project.clientName} / {p.project.name}
          </Line>
          <Line label="Dates">
            {p.contract.startsOn} to {p.contract.endsOn ?? "no end date"}
          </Line>
          <Line label="Renewal">
            {RENEWAL_WORDS[p.contract.renewal]}
            {p.contract.renewalTermMonths ? `, every ${plural(p.contract.renewalTermMonths, "month", "months")}` : ""}
          </Line>
          <Line label="Notice">{plural(p.contract.noticeDays, "day", "days")}</Line>
        </dl>
      );
    case "team":
      return (
        <dl className={styles.facts}>
          <Line label="Team">{p.name}</Line>
          <Line label="People">
            {p.people.length ? (
              <span className={styles.factPeople}>
                {p.people.map((x) => (
                  <span key={x.id} className={styles.factMark}>
                    <Avatar name={x.name} src={x.avatarUrl} size={20} />
                    {x.name}
                  </span>
                ))}
              </span>
            ) : (
              "None yet"
            )}
          </Line>
        </dl>
      );
    case "projectTeam":
      return (
        <dl className={styles.facts}>
          <Line label="Project">
            {p.project.clientName} / {p.project.name}
          </Line>
          <Line label="Team">{p.team.name}</Line>
          <Line label={p.remove ? "Leave" : "Join"}>
            {p.people.length ? (
              <span className={styles.factPeople}>
                {p.people.map((x) => (
                  <span key={x.id} className={styles.factMark}>
                    <Avatar name={x.name} src={x.avatarUrl} size={20} />
                    {x.name}
                  </span>
                ))}
              </span>
            ) : p.remove ? (
              "Nobody"
            ) : (
              "Nobody new: everyone on the team is already on the project"
            )}
          </Line>
          {p.remove && p.people.length ? (
            <Line label="Note">People on the project directly or through another team stay on it.</Line>
          ) : null}
        </dl>
      );
    case "projectGroup":
      return (
        <dl className={styles.facts}>
          <Line label="Group">
            {p.name}
            {p.group ? null : <span className={styles.factNote}> new</span>}
          </Line>
          <Line label="Projects">
            {p.projects.length ? p.projects.map((x) => `${x.clientName} / ${x.name}`).join(", ") : "None yet"}
          </Line>
        </dl>
      );
    case "clientParent":
      return (
        <dl className={styles.facts}>
          <Line label="Client">
            <span className={styles.factMark}>
              <Logo name={p.client.name} src={p.client.logoUrl} size={16} />
              {p.client.name}
            </span>
          </Line>
          <Line label="Parent">
            {p.parent ? (
              <span className={styles.factMark}>
                <Logo name={p.parent.name} src={p.parent.logoUrl} size={16} />
                {p.parent.name}
              </span>
            ) : (
              "None, a top-level client"
            )}
          </Line>
          {p.before ? <Line label="Parent now">{p.before.name}</Line> : null}
        </dl>
      );
  }
}

const DONE_WORDS: Record<ManageProposal["kind"], (p: ManageProposal) => string> = {
  client: () => "Client created",
  project: (p) => (p.kind === "project" && !("id" in p.client) ? "Client and project created" : "Project created"),
  change: () => "Project changed",
  billing: () => "Billed amount recorded",
  expense: () => "Expense added",
  invoice: () => "Draft invoice made",
  clientStatus: (p) => (p.kind === "clientStatus" && p.active ? "Client is active" : "Client is inactive"),
  invite: () => "Invited",
  contract: () => "Contract added",
  team: () => "Team created",
  projectTeam: (p) => (p.kind === "projectTeam" && p.remove ? "Team removed" : "Team added"),
  projectGroup: (p) => (p.kind === "projectGroup" && p.group ? "Projects added to group" : "Project group created"),
  clientParent: (p) => (p.kind === "clientParent" && !p.parent ? "Parent cleared" : "Parent set"),
};

export function ManageProposalCard({ part }: { part: ManagePart }) {
  const ctx = useAssistant();
  const [busy, setBusy] = useState(false);
  const proposal = (ctx?.proposals[part.toolCallId] as unknown as ManageProposal | undefined) ?? null;
  const outcome = part.state === "output-available" ? (part.output as WriteOutcome | undefined) : undefined;

  useEffect(() => {
    if (!ctx || part.state !== "input-available" || proposal || ctx.claimed.has(part.toolCallId)) return;
    ctx.claimed.add(part.toolCallId);
    void resolvePart(part, ctx.setup.slug).then((r) => {
      if (r.ok) ctx.rememberProposal(part.toolCallId, r.value as never);
      else
        ctx.addToolOutput({
          tool: part.toolName,
          toolCallId: part.toolCallId,
          output: "refused" in r ? { status: "refused", error: r.refused } : { status: "needs_clarification", question: r.clarify.question, options: r.clarify.options },
        } as never);
    });
  }, [ctx, part, proposal]);

  if (!ctx) return null;
  if (outcome?.status === "needs_clarification") return null;
  const finish = (output: WriteOutcome) => ctx.addToolOutput({ tool: part.toolName, toolCallId: part.toolCallId, output } as never);

  async function confirm() {
    if (!ctx || !proposal || busy) return;
    setBusy(true);
    const result = await applyManage(ctx.setup.slug, proposal);
    if (result.status === "done") await ctx.refreshProjects();
    setBusy(false);
    void finish(result);
  }

  if (!proposal) {
    if (outcome) return <p className={styles.result}>{outcome.status === "done" ? outcome.summary : outcome.status === "refused" ? outcome.error : "Cancelled."}</p>;
    return <p className={styles.status}>Preparing the change</p>;
  }

  const pending = part.state === "input-available";
  const label = title(proposal);
  return (
    <section className={styles.proposal} aria-label={label} data-state={outcome?.status ?? "pending"}>
      <header className={styles.proposalHead}>
        <span className={styles.proposalTitle}>{label}</span>
      </header>
      <Facts p={proposal} />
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
              {DONE_WORDS[proposal.kind](proposal)}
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
