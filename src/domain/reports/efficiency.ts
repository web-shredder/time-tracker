// The Efficiency report: billable share, non-billable time on internal projects, and fees, cost
// and margin per client for a range of months. Fees follow the revenue rule (revenue.ts): a
// billed amount where a project month has one, else a retainer's standing fee, else hourly
// minutes at rate; fixed-fee projects add their billed amounts. AI usage (usage.ts): its cost is
// added to people's cost before margin, for an owner; its billable amount is a fee on hourly
// projects in months without a billed amount; requests and tokens are shown beside hours.

import { monthEndOf } from "./dates";
import { WORK_TYPES, type EntryFilter, type ProjectType } from "./filter";
import { centsFromCentMinutes, int, intOrNull, perHourFromCentMinutes, share } from "./numbers";
import { activeInMonth, overageCostCentMinutes, type RetainerHistory } from "./retainers";
import { billingKey, type BillingInfo, type FeeSources } from "./revenue";
import type { UsageMonth } from "./usage";

/** A row of public.report_efficiency_projects, as PostgREST returns it. */
export type EfficiencyProjectSql = {
  project_id: string;
  project_name: string;
  project_type: ProjectType;
  client_id: string;
  client_name: string;
  minutes: number;
  billable_minutes: number;
  billable_cent_minutes: number | null;
  cost_cent_minutes: number | null;
};

export type InternalProjectRow = {
  projectId: string;
  projectName: string;
  clientName: string;
  minutes: number;
  nonBillableMinutes: number;
  filter: EntryFilter;
};

export type EfficiencyClientRow = {
  clientId: string;
  clientName: string;
  /** Minutes on the client's retainer, fixed-fee and hourly projects. */
  minutes: number;
  billableMinutes: number;
  /** Monthly fees of the client's retainers for the months in range. */
  retainerFeeCents: number;
  /** Hourly projects: the billed amount in a month that has one, else minutes x billable rate. */
  hourlyBillableCents: number;
  /** Fixed-fee projects: the billed amounts. */
  fixedFeeCents: number;
  /** Retainer fees plus hourly amounts plus fixed-fee billed amounts. */
  feeCents: number;
  /** feeCents by where it came from: billed amounts, retainers' standing fees, hours at rate. */
  feeSources: FeeSources;
  /** People's cost plus AI cost. Owner only; null for everyone else. */
  costCents: number | null;
  /** The cost of the hours logged. Owner only. */
  peopleCostCents: number | null;
  /** The cost of AI usage on the client's work. Owner only. */
  aiCostCents: number | null;
  /** AI usage on the client's work, beside the hours. */
  aiRequests: number;
  aiTokensIn: number;
  aiTokensOut: number;
  /** Fees minus people's cost minus AI cost. Owner only. */
  marginCents: number | null;
  /** round((fees - cost) x 60 / minutes). */
  marginPerHourCents: number | null;
  /** round(fees x 60 / minutes). null without minutes. */
  effectiveHourlyRateCents: number | null;
  /** Minutes over allotment across the client's retainers, summed per retainer month. */
  overAllotmentMinutes: number;
  /** Those minutes priced at each retainer month's average cost rate. Owner only; null otherwise. */
  overAllotmentCostCents: number | null;
  /** The entries behind minutes, cost and the rates; the entries behind the hourly amount. */
  filters: { minutes: EntryFilter; hourly: EntryFilter | null };
};

export type EfficiencyReport = {
  /** First day of the first month. */
  from: string;
  /** Last day of the last month. */
  to: string;
  totals: {
    /** Minutes on every project type except time off. */
    loggedMinutes: number;
    billableMinutes: number;
    /** billable / logged, or null without logged minutes. */
    billableShare: number | null;
    filters: { logged: EntryFilter; billable: EntryFilter };
  };
  /** Internal projects, most non-billable minutes first. */
  internal: InternalProjectRow[];
  /** Lowest margin per hour first; lowest fee per hour (effective rate) first when cost is hidden. */
  clients: EfficiencyClientRow[];
};

type ClientAcc = {
  clientId: string;
  clientName: string;
  minutes: number;
  billableMinutes: number;
  retainerFeeCents: number;
  /** Hourly minutes x rate in months without a billed amount. */
  hourlyCentMinutes: number;
  /** Billed amounts on hourly projects. */
  hourlyBilledCents: number;
  fixedFeeCents: number;
  sources: FeeSources;
  costCentMinutes: number | null;
  overMinutes: number;
  overCentMinutes: number | null;
  projectIds: string[];
  hourlyProjectIds: string[];
  aiCostCents: number | null;
  aiBillableCents: number;
  aiRequests: number;
  aiTokensIn: number;
  aiTokensOut: number;
};

const CLIENT_TYPES: ProjectType[] = ["retainer", "fixed_fee", "hourly"];

function compareNullable(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

export function buildEfficiencyReport(input: {
  /** First day of the first month. */
  fromMonth: string;
  /** First day of the last month. */
  toMonth: string;
  projects: EfficiencyProjectSql[];
  /** Retainer histories covering the range (and the rollover history before it). */
  histories: RetainerHistory[];
  /** True for an owner only (costVisibleTo). */
  costVisible: boolean;
  /** True when the caller sees every project (owner and admin). Defaults to costVisible. */
  allProjects?: boolean;
  /** Billed amounts in the range (the retainers' are already in their histories). */
  billings?: BillingInfo[];
  /** Hourly projects' minutes x rate per month, so a billed month replaces its own amount. */
  hourlyMonths?: { projectId: string; month: string; billableCentMinutes: number | null }[];
  /** AI usage per project and month in the range (usageMonths). */
  usage?: UsageMonth[];
}): EfficiencyReport {
  const from = input.fromMonth;
  const to = monthEndOf(input.toMonth);
  let logged = 0;
  let billable = 0;
  const internal: InternalProjectRow[] = [];
  const clients = new Map<string, ClientAcc>();
  const client = (id: string, name: string): ClientAcc => {
    let c = clients.get(id);
    if (!c) {
      c = {
        clientId: id,
        clientName: name,
        minutes: 0,
        billableMinutes: 0,
        retainerFeeCents: 0,
        hourlyCentMinutes: 0,
        hourlyBilledCents: 0,
        fixedFeeCents: 0,
        sources: { billed: 0, standing: 0, rate: 0 },
        costCentMinutes: input.costVisible ? 0 : null,
        overMinutes: 0,
        overCentMinutes: input.costVisible ? 0 : null,
        projectIds: [],
        hourlyProjectIds: [],
        aiCostCents: input.costVisible ? 0 : null,
        aiBillableCents: 0,
        aiRequests: 0,
        aiTokensIn: 0,
        aiTokensOut: 0,
      };
      clients.set(id, c);
    }
    return c;
  };

  for (const p of input.projects) {
    const minutes = int(p.minutes);
    const billableMinutes = int(p.billable_minutes);
    if (p.project_type === "time_off") continue;
    logged += minutes;
    billable += billableMinutes;
    if (p.project_type === "internal") {
      internal.push({
        projectId: p.project_id,
        projectName: p.project_name,
        clientName: p.client_name,
        minutes,
        nonBillableMinutes: minutes - billableMinutes,
        filter: { from, to, projectIds: [p.project_id], billable: false },
      });
      continue;
    }
    if (!CLIENT_TYPES.includes(p.project_type)) continue;
    const c = client(p.client_id, p.client_name);
    c.minutes += minutes;
    c.billableMinutes += billableMinutes;
    c.projectIds.push(p.project_id);
    const cost = intOrNull(p.cost_cent_minutes);
    c.costCentMinutes = c.costCentMinutes === null || cost === null ? null : c.costCentMinutes + cost;
    if (p.project_type === "hourly") {
      c.hourlyCentMinutes += int(p.billable_cent_minutes);
      c.hourlyProjectIds.push(p.project_id);
    }
  }

  // Billed months of hourly and fixed-fee projects: an hourly month's billed amount replaces its
  // amount at rate; a fixed-fee month's billed amount is its fee.
  const billedHourly = new Set<string>();
  for (const b of input.billings ?? []) {
    if (b.month < from || b.month > input.toMonth) continue;
    if (b.projectType !== "hourly" && b.projectType !== "fixed_fee") continue;
    const c = client(b.clientId, b.clientName);
    if (!c.projectIds.includes(b.projectId)) c.projectIds.push(b.projectId);
    c.sources.billed += b.amountCents;
    if (b.projectType === "fixed_fee") c.fixedFeeCents += b.amountCents;
    else {
      c.hourlyBilledCents += b.amountCents;
      billedHourly.add(billingKey(b.projectId, b.month));
      if (!c.hourlyProjectIds.includes(b.projectId)) c.hourlyProjectIds.push(b.projectId);
    }
  }
  if (billedHourly.size > 0) {
    const clientOf = new Map(input.projects.map((p) => [p.project_id, p.client_id]));
    for (const m of input.hourlyMonths ?? []) {
      if (!billedHourly.has(billingKey(m.projectId, m.month))) continue;
      const c = clients.get(clientOf.get(m.projectId) ?? "");
      if (c) c.hourlyCentMinutes -= m.billableCentMinutes ?? 0;
    }
  }

  // AI usage on client work. Internal and time off usage is not a client's.
  for (const u of input.usage ?? []) {
    if (u.month < from || u.month > input.toMonth) continue;
    if (!CLIENT_TYPES.includes(u.projectType)) continue;
    const c = client(u.clientId, u.clientName);
    if (!c.projectIds.includes(u.projectId)) c.projectIds.push(u.projectId);
    c.aiRequests += u.requests;
    c.aiTokensIn += u.tokensIn;
    c.aiTokensOut += u.tokensOut;
    // A row without cost (the database returns none to anyone but an owner) leaves AI cost unknown.
    if (c.aiCostCents !== null) c.aiCostCents = u.costCents === null ? null : c.aiCostCents + u.costCents;
    // The revenue rule: a billable AI amount is a fee on an hourly month without a billed amount.
    if (u.projectType === "hourly" && u.billableCents !== null && !billedHourly.has(billingKey(u.projectId, u.month))) {
      c.aiBillableCents += Math.round(u.billableCents);
      if (!c.hourlyProjectIds.includes(u.projectId)) c.hourlyProjectIds.push(u.projectId);
    }
  }

  for (const h of input.histories) {
    for (const m of h.months) {
      if (m.month < from || m.month > input.toMonth) continue;
      if (!activeInMonth(h, m.month)) continue;
      const c = client(h.clientId, h.clientName);
      c.retainerFeeCents += m.monthlyFeeCents ?? 0;
      if (m.monthlyFeeCents !== null) {
        if (m.feeSource === "billed") c.sources.billed += m.monthlyFeeCents;
        else c.sources.standing += m.monthlyFeeCents;
      }
      // A month with no hour allotment (fee only) has no hours over.
      const over = m.allottedMinutes > 0 ? Math.max(0, m.usedMinutes - m.allottedMinutes) : 0;
      c.overMinutes += over;
      if (c.overCentMinutes !== null) {
        c.overCentMinutes =
          m.costCentMinutes === null ? null : c.overCentMinutes + overageCostCentMinutes(over, m.usedMinutes, m.costCentMinutes);
      }
    }
  }

  const rows: EfficiencyClientRow[] = [...clients.values()]
    .filter((c) => c.minutes > 0 || c.retainerFeeCents > 0 || c.fixedFeeCents > 0 || c.hourlyBilledCents > 0 || c.aiRequests > 0)
    .map((c) => {
      const rateCents = centsFromCentMinutes(c.hourlyCentMinutes) + c.aiBillableCents;
      const feeCentMinutes = (c.retainerFeeCents + c.hourlyBilledCents + c.fixedFeeCents + rateCents) * 60;
      // Without people cost (not an owner) AI cost is not shown either.
      const aiCost = c.aiCostCents === null || c.costCentMinutes === null ? null : Math.round(c.aiCostCents);
      const peopleCost = c.costCentMinutes === null ? null : centsFromCentMinutes(c.costCentMinutes);
      const totalCostCentMinutes = c.costCentMinutes === null || aiCost === null ? null : c.costCentMinutes + aiCost * 60;
      const marginCentMinutes = totalCostCentMinutes === null ? null : feeCentMinutes - totalCostCentMinutes;
      return {
        clientId: c.clientId,
        clientName: c.clientName,
        minutes: c.minutes,
        billableMinutes: c.billableMinutes,
        retainerFeeCents: c.retainerFeeCents,
        hourlyBillableCents: rateCents + c.hourlyBilledCents,
        fixedFeeCents: c.fixedFeeCents,
        feeCents: centsFromCentMinutes(feeCentMinutes),
        feeSources: { ...c.sources, rate: rateCents },
        costCents: totalCostCentMinutes === null ? null : centsFromCentMinutes(totalCostCentMinutes),
        peopleCostCents: peopleCost,
        aiCostCents: aiCost,
        aiRequests: c.aiRequests,
        aiTokensIn: c.aiTokensIn,
        aiTokensOut: c.aiTokensOut,
        marginCents: marginCentMinutes === null ? null : centsFromCentMinutes(marginCentMinutes),
        marginPerHourCents: marginCentMinutes === null ? null : perHourFromCentMinutes(marginCentMinutes, c.minutes),
        effectiveHourlyRateCents: perHourFromCentMinutes(feeCentMinutes, c.minutes),
        overAllotmentMinutes: c.overMinutes,
        overAllotmentCostCents: c.overCentMinutes === null ? null : centsFromCentMinutes(c.overCentMinutes),
        filters: {
          minutes: { from, to, projectIds: c.projectIds },
          hourly: c.hourlyProjectIds.length > 0 ? { from, to, projectIds: c.hourlyProjectIds } : null,
        },
      };
    })
    // Without cost (everyone but an owner) the order is by fee per hour alone, so it reveals
    // nothing about cost.
    .sort(
      (a, b) =>
        (input.costVisible ? compareNullable(a.marginPerHourCents, b.marginPerHourCents) : 0) ||
        compareNullable(a.effectiveHourlyRateCents, b.effectiveHourlyRateCents) ||
        a.clientName.localeCompare(b.clientName),
    );

  internal.sort((a, b) => b.nonBillableMinutes - a.nonBillableMinutes || a.projectName.localeCompare(b.projectName));
  // A manager's figures cover the projects they manage, so their filter names those projects.
  const loggedFilter: EntryFilter = (input.allProjects ?? input.costVisible)
    ? { from, to, projectTypes: WORK_TYPES }
    : {
        from,
        to,
        projectIds: input.projects.filter((p) => p.project_type !== "time_off").map((p) => p.project_id),
      };
  return {
    from,
    to,
    totals: {
      loggedMinutes: logged,
      billableMinutes: billable,
      billableShare: share(billable, logged),
      filters: { logged: loggedFilter, billable: { ...loggedFilter, billable: true } },
    },
    internal,
    clients: rows,
  };
}

export type RolledEfficiencyRow = {
  row: EfficiencyClientRow;
  /** The rows totalled into row: the parent's own row first, then its children. Empty for a client with no children. */
  children: EfficiencyClientRow[];
};

/**
 * "Roll up to parent" for the Efficiency report's clients. A parent's row sums its own row and its
 * children's (hours, fees, cost, margin, hours over allotment and their cost); its per-hour
 * figures are recomputed from those sums; its entry filters list every project behind them. The
 * rows sort as buildEfficiencyReport sorts clients. Cost fields stay null when they are null on
 * every summed row, so a role that does not see cost still sees none.
 */
export function rollUpEfficiencyClients(
  rows: EfficiencyClientRow[],
  parentOf: Map<string, string>,
  parentNames: Map<string, string>,
  costVisible: boolean,
): RolledEfficiencyRow[] {
  const own = new Map<string, EfficiencyClientRow>();
  const kids = new Map<string, EfficiencyClientRow[]>();
  for (const r of rows) {
    const parent = parentOf.get(r.clientId);
    if (parent) kids.set(parent, [...(kids.get(parent) ?? []), r]);
    else own.set(r.clientId, r);
  }
  const sumNullable = (list: (number | null)[]) => (list.every((v) => v === null) ? null : list.reduce<number>((s, v) => s + (v ?? 0), 0));
  const out: RolledEfficiencyRow[] = [];
  const keys = new Set([...own.keys(), ...kids.keys()]);
  for (const key of keys) {
    const children = kids.get(key) ?? [];
    const self = own.get(key);
    if (children.length === 0) {
      out.push({ row: self!, children: [] });
      continue;
    }
    const members = self ? [self, ...children] : children;
    const total = (pick: (r: EfficiencyClientRow) => number) => members.reduce((s, r) => s + pick(r), 0);
    const minutes = total((r) => r.minutes);
    const feeCents = total((r) => r.feeCents);
    const costCents = sumNullable(members.map((r) => r.costCents));
    const marginCents = sumNullable(members.map((r) => r.marginCents));
    const first = members[0].filters.minutes;
    const hourlyIds = members.flatMap((r) => r.filters.hourly?.projectIds ?? []);
    out.push({
      row: {
        clientId: key,
        clientName: self?.clientName ?? parentNames.get(key) ?? "",
        minutes,
        billableMinutes: total((r) => r.billableMinutes),
        retainerFeeCents: total((r) => r.retainerFeeCents),
        hourlyBillableCents: total((r) => r.hourlyBillableCents),
        fixedFeeCents: total((r) => r.fixedFeeCents),
        feeCents,
        feeSources: {
          billed: total((r) => r.feeSources.billed),
          standing: total((r) => r.feeSources.standing),
          rate: total((r) => r.feeSources.rate),
        },
        costCents,
        peopleCostCents: sumNullable(members.map((r) => r.peopleCostCents)),
        aiCostCents: sumNullable(members.map((r) => r.aiCostCents)),
        aiRequests: total((r) => r.aiRequests),
        aiTokensIn: total((r) => r.aiTokensIn),
        aiTokensOut: total((r) => r.aiTokensOut),
        marginCents,
        marginPerHourCents: marginCents === null || minutes <= 0 ? null : Math.round((marginCents * 60) / minutes),
        effectiveHourlyRateCents: minutes <= 0 ? null : Math.round((feeCents * 60) / minutes),
        overAllotmentMinutes: total((r) => r.overAllotmentMinutes),
        overAllotmentCostCents: sumNullable(members.map((r) => r.overAllotmentCostCents)),
        filters: {
          minutes: { from: first.from, to: first.to, projectIds: members.flatMap((r) => r.filters.minutes.projectIds ?? []) },
          hourly: hourlyIds.length > 0 ? { from: first.from, to: first.to, projectIds: hourlyIds } : null,
        },
      },
      children: members,
    });
  }
  return out.sort(
    (a, b) =>
      (costVisible ? compareNullable(a.row.marginPerHourCents, b.row.marginPerHourCents) : 0) ||
      compareNullable(a.row.effectiveHourlyRateCents, b.row.effectiveHourlyRateCents) ||
      a.row.clientName.localeCompare(b.row.clientName),
  );
}
