import "server-only";
import { addMonths, monthEndOf } from "@/domain/reports/dates";
import { retainerHistories, type RetainerMonthSql } from "@/domain/reports/retainers";
import { buildClientHealth, type ClientHealth } from "@/domain/trends/clients";
import { monthRange, priorRange, type RangeKey } from "@/domain/trends/range";
import { parseProjectMonths, type ClientLastEntrySql, type ProjectMonthSql } from "@/domain/trends/sql";
import { todayIn } from "@/domain/week";
import type { Result } from "../../act";
import { loadReportOptions } from "../options";
import { loadRenewalsReport } from "../renewals";
import { loadBillings, reportContext, rpcRows } from "../shared";
import { billingLookup } from "@/domain/reports/revenue";
import { rowsByYear, timed, TREND_ROLLOVER_HISTORY } from "./shared";
import { costVisibleTo } from "@/domain/reports/cost";
import { loadUsageMonths } from "../usage";

export type { ClientHealth, ClientHealthRow } from "@/domain/trends/clients";
import type { ClientHealthRow } from "@/domain/trends/clients";

export type ClientTrends = {
  today: string;
  range: RangeKey;
  health: ClientHealth;
  logos: Record<string, string | null>;
  /** The workspace has child clients, so "Roll up to parent" applies. */
  hasParents: boolean;
  /** Rolled up: per parent row, the rows totalled into it (the parent's own first, then its children). */
  children: Record<string, ClientHealthRow[]> | null;
};

/**
 * Client health over the range, against the same number of months before it. Owner and admin
 * see every active client; a manager sees the clients of the projects they manage. Contracts
 * come from the Renewals report's loader; when they cannot be read the column stays empty.
 *
 * With rollup, each child client's rows count under its parent and the screen's rows are the
 * parents and the clients without one; every figure and flag of a parent row is computed over the
 * parent and its children together, from the same rows row-level security returned. children
 * then holds, per parent, the rows of the parent and each child on their own.
 */
export async function loadClientTrends(slug: string, rangeKey: RangeKey, rollup = false): Promise<Result<{ trends: ClientTrends }>> {
  const c = await reportContext(slug, "manager");
  if (!c.ok) return c;
  const { db, ws, role } = c.ctx;
  const today = todayIn(ws.timezone);
  const range = monthRange(rangeKey, today);
  const prior = priorRange(range);
  // Six complete months before the last one for the fee per hour average, and the same window
  // for "months over", may reach before the prior period.
  const sumsFrom = [prior.from, addMonths(range.current, -7)].sort()[0];
  try {
    const [projectMonths, retainers, last, options, renewals, billings, usage] = await timed(
      `clients ${rangeKey}`,
      Promise.all([
        rowsByYear<ProjectMonthSql>(db, "trend_project_months", ws.id, sumsFrom, today, {}, null, 24),
        rowsByYear<RetainerMonthSql>(db, "trend_retainer_months", ws.id, addMonths(sumsFrom, -TREND_ROLLOVER_HISTORY), monthEndOf(range.current), {}, null, 18),
        rpcRows<ClientLastEntrySql>(db, "trend_client_last_entry", { p_ws: ws.id }),
        loadReportOptions(slug),
        loadRenewalsReport(slug),
        loadBillings(db, ws.id, addMonths(sumsFrom, -TREND_ROLLOVER_HISTORY), monthEndOf(range.current)),
        loadUsageMonths(db, ws.id, range.from, today),
      ]),
    );
    const input = {
      range,
      today,
      projectMonths: parseProjectMonths(projectMonths),
      priorFrom: prior.from,
      priorTo: prior.to,
      histories: retainerHistories(retainers, billingLookup(billings)),
      billings,
      lastEntries: new Map(last.filter((r) => r.last_entry_on).map((r) => [r.client_id, r.last_entry_on!.slice(0, 10)])),
      clients: options.clients.map((x) => ({ id: x.id, name: x.name, inactive: x.inactive })),
      projects: options.projects.map((p) => ({ id: p.id, clientId: p.clientId, name: p.name, type: p.type, archived: p.archived })),
      contracts: renewals.ok ? renewals.report.rows : [],
      usage,
      costVisible: costVisibleTo(role),
    };
    const own = buildClientHealth(input);
    const parentOf = new Map(Object.entries(options.groups.clientParents));
    let health = own;
    let children: Record<string, ClientHealthRow[]> | null = null;
    if (rollup && parentOf.size > 0) {
      const up = (id: string) => parentOf.get(id) ?? id;
      const name = new Map(options.clients.map((x) => [x.id, x.name]));
      const lastEntries = new Map<string, string>();
      for (const [id, date] of input.lastEntries) {
        const key = up(id);
        if (!lastEntries.has(key) || lastEntries.get(key)! < date) lastEntries.set(key, date);
      }
      health = buildClientHealth({
        ...input,
        projectMonths: input.projectMonths.map((r) => ({ ...r, clientId: up(r.clientId), clientName: name.get(up(r.clientId)) ?? r.clientName })),
        histories: input.histories.map((h) => ({ ...h, clientId: up(h.clientId), clientName: name.get(up(h.clientId)) ?? h.clientName })),
        billings: input.billings.map((b) => ({ ...b, clientId: up(b.clientId), clientName: name.get(up(b.clientId)) ?? b.clientName })),
        lastEntries,
        clients: input.clients.filter((x) => !parentOf.has(x.id)),
        projects: input.projects.map((p) => ({ ...p, clientId: up(p.clientId) })),
        contracts: input.contracts.map((c) => ({ ...c, clientId: up(c.clientId) })),
        usage: input.usage.map((u) => ({ ...u, clientId: up(u.clientId) })),
      });
      children = {};
      for (const row of health.rows) {
        const members = own.rows.filter((r) => r.clientId === row.clientId || parentOf.get(r.clientId) === row.clientId);
        if (members.some((r) => r.clientId !== row.clientId)) {
          children[row.clientId] = members.sort((a, b) => (a.clientId === row.clientId ? -1 : b.clientId === row.clientId ? 1 : a.clientName.localeCompare(b.clientName)));
        }
      }
    }
    return {
      ok: true,
      trends: {
        today,
        range: rangeKey,
        health,
        logos: Object.fromEntries(options.clients.map((x) => [x.id, x.logoUrl])),
        hasParents: parentOf.size > 0,
        children,
      },
    };
  } catch (error) {
    console.error("Client trends failed", error);
    return { ok: false, error: "Client health could not be loaded. Try again." };
  }
}
