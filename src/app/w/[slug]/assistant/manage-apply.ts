// What Confirm does on a Manage proposal: the panel calls the same server actions the screens
// call, so their checks and the database's role rules apply. The outcome, including a refusal,
// goes back to the model as the tool's result.

import { describeManage, dollarsText, monthText, TYPE_WORDS, type ManageProposal } from "@/domain/assistant/manage-resolve";
import type { WriteOutcome } from "@/domain/assistant/schemas";
import { createClient, setClientActive, setClientWebsite } from "@/server/clients";
import { saveContract } from "@/server/contracts";
import { addProjectsToGroup, createProjectGroup, createTeam, setClientParent, setProjectTeams } from "@/server/groups";
import { projectBudgetFields, projectPeople, projectTeams } from "@/server/manage";
import { setProjectBudget } from "@/server/project-budgets";
import { inviteMember } from "@/server/members";
import { invitationNote } from "@/server/invitations/send";
import { addRetainerTerms, archiveProject, changeProjectType, createProjectWithClient, renameProject, setProjectMembers } from "@/server/projects";
import { setProjectBilling } from "@/server/billings";
import { addExpenseByNameAction, draftInvoiceForClientAction } from "@/server/invoicing/actions";
import { setProjectRate } from "@/server/rates";

const hoursText = (minutes: number) => String(Math.round((minutes / 60) * 100) / 100);
const moneyText = (cents: number | null) => (cents === null ? "" : (cents / 100).toFixed(2));
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export async function applyManage(slug: string, p: ManageProposal): Promise<WriteOutcome> {
  const refused = (error: string): WriteOutcome => ({ status: "refused", error });
  try {
    switch (p.kind) {
      case "client": {
        const r = await createClient(slug, p.name);
        if (!r.ok) return refused(r.error);
        if (p.website) await setClientWebsite(slug, r.id, p.website);
        return { status: "done", summary: `Created the client ${p.name} (id ${r.id}).` };
      }
      case "project": {
        const r = await createProjectWithClient(slug, {
          client: "id" in p.client ? { id: p.client.id } : { name: p.client.newName, website: p.client.website ?? undefined },
          name: p.name,
          type: p.type,
          openToAll: p.openToAll,
          ...(p.terms
            ? {
                terms: {
                  startMonth: p.terms.startMonth,
                  monthlyHours: hoursText(p.terms.monthlyMinutes),
                  monthlyFee: moneyText(p.terms.monthlyFeeCents),
                  rolloverMonths: p.terms.rolloverMonths,
                },
              }
            : {}),
          ...(p.type === "fixed_fee" || p.type === "hourly"
            ? { fee: moneyText(p.feeCents), budgetHours: p.budgetMinutes === null ? "" : hoursText(p.budgetMinutes), budgetSource: "set" as const }
            : {}),
          startsOn: p.startsOn ?? undefined,
          endsOn: p.endsOn ?? undefined,
          ...(p.rateCents !== null ? { projectRate: moneyText(p.rateCents) } : {}),
          people: p.people.map((x) => ({ memberId: x.id, isManager: x.manager })),
          contract: p.contract
            ? {
                endsOn: p.contract.endsOn ?? "",
                renewal: p.contract.renewal,
                renewalTermMonths: p.contract.renewalTermMonths ? String(p.contract.renewalTermMonths) : "",
                noticeDays: String(p.contract.noticeDays),
              }
            : null,
        });
        if (!r.ok) return refused(r.error);
        const client = r.clientCreated ? ` and the new client ${r.clientName}` : "";
        return { status: "done", summary: `Created the project ${r.clientName} / ${p.name}${client} (project id ${r.id}): ${describeManage(p)}.` };
      }
      case "change": {
        const id = p.project.id;
        const done: string[] = [];
        if (p.rename) {
          const r = await renameProject(slug, id, p.rename);
          if (!r.ok) return refused(r.error);
          done.push(`renamed to ${p.rename}`);
        }
        if (p.type) {
          // The same action the project's Edit dialog calls.
          const r = await changeProjectType(slug, id, p.type as "retainer" | "fixed_fee" | "hourly");
          if (!r.ok) return refused(done.length ? `Done: ${done.join(", ")}. Then refused: ${r.error}` : r.error);
          done.push(`type ${TYPE_WORDS[p.type].toLowerCase()}`);
        }
        if (p.terms) {
          const r = await addRetainerTerms(slug, id, {
            startMonth: p.terms.startMonth,
            monthlyHours: hoursText(p.terms.monthlyMinutes),
            monthlyFee: moneyText(p.terms.monthlyFeeCents),
            rolloverMonths: p.terms.rolloverMonths,
          });
          if (!r.ok) return refused(done.length ? `Done: ${done.join(", ")}. Then refused: ${r.error}` : r.error);
          done.push(
            `new terms from ${monthText(p.terms.startMonth)}: ${hoursText(p.terms.monthlyMinutes)} hours and ${p.terms.monthlyFeeCents !== null ? dollarsText(p.terms.monthlyFeeCents) : "no fee"} a month`,
          );
        }
        if (p.add.length || p.remove.length) {
          const current = await projectPeople(slug, id);
          if (!current.ok) return refused(current.error);
          const removeIds = new Set(p.remove.map((x) => x.id));
          const rows = [
            ...current.rows.filter((x) => !removeIds.has(x.memberId)),
            ...p.add.filter((a) => !current.rows.some((x) => x.memberId === a.id)).map((a) => ({ memberId: a.id, isManager: a.manager, rateCents: null })),
          ];
          const r = await setProjectMembers(slug, id, rows);
          if (!r.ok) return refused(done.length ? `Done: ${done.join(", ")}. Then refused: ${r.error}` : r.error);
          if (p.add.length) done.push(`added ${p.add.map((x) => x.name).join(", ")}`);
          if (p.remove.length) done.push(`removed ${p.remove.map((x) => x.name).join(", ")}`);
        }
        if (p.rateCents !== null) {
          const r = await setProjectRate(slug, id, p.rateCents);
          if (!r.ok) return refused(done.length ? `Done: ${done.join(", ")}. Then refused: ${r.error}` : r.error);
          done.push(`project rate ${dollarsText(p.rateCents)} an hour`);
        }
        if (p.budget) {
          // The fields the proposal leaves out keep their saved values.
          const current = await projectBudgetFields(slug, id);
          if (!current.ok) return refused(done.length ? `Done: ${done.join(", ")}. Then refused: ${current.error}` : current.error);
          const b = { ...current.budget, ...p.budget };
          const r = await setProjectBudget(slug, id, {
            fee: moneyText(b.feeCents ?? null),
            hours: b.budgetMinutes === undefined || b.budgetMinutes === null ? "" : hoursText(b.budgetMinutes),
            source: p.budget.budgetMinutes !== undefined ? "set" : current.source,
            startsOn: b.startsOn ?? "",
            endsOn: b.endsOn ?? "",
            note: "Changed through the assistant",
          });
          if (!r.ok) return refused(done.length ? `Done: ${done.join(", ")}. Then refused: ${r.error}` : r.error);
          const word = (p.type ?? p.project.type) === "hourly" ? "cap" : "total fee";
          if (p.budget.feeCents !== undefined) done.push(`${word} ${dollarsText(p.budget.feeCents)}`);
          if (p.budget.budgetMinutes !== undefined) done.push(`hours budget ${hoursText(p.budget.budgetMinutes)} hours`);
          if (p.budget.startsOn) done.push(`start date ${p.budget.startsOn}`);
          if (p.budget.endsOn) done.push(`end date ${p.budget.endsOn}`);
        }
        if (p.archive !== null) {
          const r = await archiveProject(slug, id, p.archive);
          if (!r.ok) return refused(done.length ? `Done: ${done.join(", ")}. Then refused: ${r.error}` : r.error);
          done.push(p.archive ? "archived" : "restored");
        }
        return { status: "done", summary: `${p.project.clientName} / ${p.rename ?? p.project.name}: ${done.join(", ")}.` };
      }
      case "expense": {
        const r = await addExpenseByNameAction(slug, { projectId: p.project.id, category: p.category, date: p.date, amountCents: p.cents, units: p.units, notes: p.notes });
        if (!r.ok) return refused(r.error);
        return { status: "done", summary: `Added the expense on ${p.project.clientName} / ${p.project.name} for ${p.date}.` };
      }
      case "invoice": {
        const r = await draftInvoiceForClientAction(slug, { clientId: p.client.id, from: p.from, to: p.to });
        if (!r.ok) return refused(r.error);
        return { status: "done", summary: `Made draft invoice ${r.number} for ${p.client.name} (/w/${slug}/invoices/${r.id}). It is not sent.` };
      }
      case "billing": {
        const r = await setProjectBilling(slug, { projectId: p.project.id, month: `${p.month}-01`, amountCents: p.cents, note: p.note });
        if (!r.ok) return refused(r.error);
        return { status: "done", summary: `Recorded ${dollarsText(p.cents)} billed for ${p.project.clientName} / ${p.project.name} in ${monthText(p.month)}.` };
      }
      case "clientStatus": {
        const r = await setClientActive(slug, p.client.id, p.active);
        if (!r.ok) return refused(r.error);
        return {
          status: "done",
          summary: `${p.client.name} is ${p.active ? "active" : "inactive"}. ${plural(r.projects, "project", "projects")} ${p.active ? "restored" : "archived"}.`,
        };
      }
      case "invite": {
        const r = await inviteMember(slug, p.email, p.name, p.role);
        if (!r.ok) return refused(r.error);
        const inv = r.invitation;
        const mail =
          inv.status === "sent"
            ? `The invitation email went to ${p.email}.`
            : `No invitation email was sent. ${invitationNote(inv)}${inv.link ? ` Link: ${inv.link}` : ""}`;
        return { status: "done", summary: `Invited ${p.name} (${p.email}) as ${p.role}. They join when they sign in with Google using that address. ${mail}` };
      }
      case "contract": {
        const c = p.contract;
        const r = await saveContract(slug, p.project.id, {
          startsOn: c.startsOn,
          endsOn: c.endsOn ?? "",
          renewal: c.renewal,
          renewalTermMonths: c.renewalTermMonths ? String(c.renewalTermMonths) : "",
          noticeDays: String(c.noticeDays),
          ownerMemberId: null,
          notes: "",
          documentUrl: "",
        });
        if (!r.ok) return refused(r.error);
        return { status: "done", summary: `Added the contract on ${p.project.clientName} / ${p.project.name}.` };
      }
      case "team": {
        const r = await createTeam(slug, { name: p.name, memberIds: p.people.map((x) => x.id) });
        if (!r.ok) return refused(r.error);
        return { status: "done", summary: `Created the team ${p.name} (id ${r.id}) with ${p.people.length ? p.people.map((x) => x.name).join(", ") : "nobody yet"}.` };
      }
      case "projectTeam": {
        const current = await projectTeams(slug, p.project.id);
        if (!current.ok) return refused(current.error);
        const next = p.remove ? current.teamIds.filter((id) => id !== p.team.id) : [...new Set([...current.teamIds, p.team.id])];
        const r = await setProjectTeams(slug, p.project.id, next);
        if (!r.ok) return refused(r.error);
        const who = p.people.length ? ` ${p.people.map((x) => x.name).join(", ")} ${p.remove ? "may leave" : "joined"} through it.` : "";
        return {
          status: "done",
          summary: `${p.remove ? "Removed" : "Added"} the ${p.team.name} team ${p.remove ? "from" : "to"} ${p.project.clientName} / ${p.project.name}.${who}`,
        };
      }
      case "projectGroup": {
        const ids = p.projects.map((x) => x.id);
        const r = p.group ? await addProjectsToGroup(slug, p.group.id, ids) : await createProjectGroup(slug, { name: p.name, projectIds: ids });
        if (!r.ok) return refused(r.error);
        const list = p.projects.map((x) => `${x.clientName} / ${x.name}`).join(", ");
        return {
          status: "done",
          summary: p.group ? `Added ${list} to the project group ${p.name}.` : `Created the project group ${p.name}${list ? ` with ${list}` : ""}.`,
        };
      }
      case "clientParent": {
        const r = await setClientParent(slug, p.client.id, p.parent?.id ?? null);
        if (!r.ok) return refused(r.error);
        return { status: "done", summary: p.parent ? `${p.client.name} is now under ${p.parent.name}.` : `${p.client.name} is a top-level client again.` };
      }
    }
  } catch {
    return refused("Could not reach the server. Try again.");
  }
}
