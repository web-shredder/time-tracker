// The Renewals report: each project's current contract, ordered by the next date someone must
// act on, in groups. Built from plain rows so the loader, the Retainers report and the
// assistant share one result.

import {
  contractStatus,
  currentContract,
  nextDecisionDate,
  noticeDeadline,
  renewalGroup,
  type ContractStatus,
  type Renewal,
  type RenewalGroup,
} from "../contracts";

export type ContractInputRow = {
  id: string;
  projectId: string;
  startsOn: string;
  endsOn: string | null;
  renewal: Renewal;
  renewalTermMonths: number | null;
  noticeDays: number;
  ownerMemberId: string | null;
};

export type ProjectInfo = {
  id: string;
  name: string;
  type: string;
  clientId: string;
  clientName: string;
  clientLogoUrl: string | null;
  archived: boolean;
};

export type RenewalRow = {
  contractId: string;
  projectId: string;
  projectName: string;
  projectType: string;
  clientId: string;
  clientName: string;
  clientLogoUrl: string | null;
  startsOn: string;
  endsOn: string | null;
  renewal: Renewal;
  renewalTermMonths: number | null;
  noticeDays: number;
  noticeDeadline: string | null;
  nextDecision: string | null;
  status: ContractStatus;
  group: RenewalGroup;
  /** The retainer's monthly fee this month; null when none or not visible to the caller. */
  monthlyFeeCents: number | null;
  owner: { id: string; name: string; avatarUrl: string | null } | null;
};

export type RenewalsReport = {
  today: string;
  rows: RenewalRow[];
  groups: { key: RenewalGroup; rows: RenewalRow[] }[];
  /** Retainers (not archived) the caller can edit that have no contract. */
  retainersWithoutContract: Pick<ProjectInfo, "id" | "name" | "clientId" | "clientName" | "clientLogoUrl">[];
};

export const GROUP_ORDER: RenewalGroup[] = ["overdue", "next_30", "next_90", "later", "no_end"];

export const GROUP_TITLES: Record<RenewalGroup, string> = {
  overdue: "Overdue",
  next_30: "Next 30 days",
  next_90: "Next 90 days",
  later: "Later",
  no_end: "No end date",
};

export function buildRenewalsReport(input: {
  today: string;
  contracts: ContractInputRow[];
  projects: ProjectInfo[];
  people: { id: string; name: string; avatarUrl: string | null }[];
  feeFor: (projectId: string) => number | null;
  /** Projects the caller may edit; contracts are already limited to these by the database. */
  editable: (projectId: string) => boolean;
}): RenewalsReport {
  const { today } = input;
  const byProject = new Map<string, ContractInputRow[]>();
  for (const c of input.contracts) {
    const list = byProject.get(c.projectId) ?? [];
    list.push(c);
    byProject.set(c.projectId, list);
  }
  const projects = new Map(input.projects.map((p) => [p.id, p]));
  const people = new Map(input.people.map((p) => [p.id, p]));

  const rows: RenewalRow[] = [];
  for (const [projectId, list] of byProject) {
    const p = projects.get(projectId);
    if (!p || p.archived) continue;
    const c = currentContract(list)!;
    const owner = c.ownerMemberId ? (people.get(c.ownerMemberId) ?? null) : null;
    rows.push({
      contractId: c.id,
      projectId,
      projectName: p.name,
      projectType: p.type,
      clientId: p.clientId,
      clientName: p.clientName,
      clientLogoUrl: p.clientLogoUrl,
      startsOn: c.startsOn,
      endsOn: c.endsOn,
      renewal: c.renewal,
      renewalTermMonths: c.renewalTermMonths,
      noticeDays: c.noticeDays,
      noticeDeadline: noticeDeadline(c),
      nextDecision: nextDecisionDate(c, today),
      status: contractStatus(c, today),
      group: renewalGroup(c, today),
      monthlyFeeCents: p.type === "retainer" ? input.feeFor(projectId) : null,
      owner: owner ? { id: owner.id, name: owner.name, avatarUrl: owner.avatarUrl } : null,
    });
  }
  rows.sort(
    (a, b) =>
      GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) ||
      (a.nextDecision ?? "9999").localeCompare(b.nextDecision ?? "9999") ||
      a.clientName.localeCompare(b.clientName) ||
      a.projectName.localeCompare(b.projectName),
  );
  const groups = GROUP_ORDER.map((key) => ({ key, rows: rows.filter((r) => r.group === key) })).filter((g) => g.rows.length);
  const retainersWithoutContract = input.projects
    .filter((p) => p.type === "retainer" && !p.archived && !byProject.has(p.id) && input.editable(p.id))
    .sort((a, b) => a.clientName.localeCompare(b.clientName) || a.name.localeCompare(b.name))
    .map((p) => ({ id: p.id, name: p.name, clientId: p.clientId, clientName: p.clientName, clientLogoUrl: p.clientLogoUrl }));
  return { today, rows, groups, retainersWithoutContract };
}

/** Contracts whose notice deadline is past or within 30 days and still open to a decision. */
export function needsNoticeSoon(r: RenewalRow): boolean {
  return r.status === "notice_overdue" || r.status === "notice_due_soon";
}

/** Contracts with a decision in the next 90 days, or overdue. */
export function renewsWithin90(r: RenewalRow): boolean {
  return r.group === "overdue" || r.group === "next_30" || r.group === "next_90";
}
