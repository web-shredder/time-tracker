import "server-only";
import type { CapacitySql } from "@/domain/reports/capacity";
import { monthRange, weekRange, type RangeKey } from "@/domain/trends/range";
import type { MemberLoggingSql, MemberMonthSql } from "@/domain/trends/sql";
import { buildTeamHealth, type TeamHealth } from "@/domain/trends/team";
import { todayIn } from "@/domain/week";
import { isId, type Result } from "../../act";
import { loadReportOptions } from "../options";
import { loadCapacityAdjustments, reportContext, rpcRows } from "../shared";
import { rowsByYear, timed } from "./shared";

export type { TeamHealth, TeamRow } from "@/domain/trends/team";

export type TeamTrends = {
  today: string;
  range: RangeKey;
  bucket: "month" | "week";
  from: string;
  health: TeamHealth;
  avatars: Record<string, string | null>;
  /** True when the caller sees only their own row (a manager or a member). */
  ownRowOnly: boolean;
  /** The team the rows are narrowed to, or "". */
  team: string;
  teams: { id: string; name: string; archived: boolean }[];
};

/**
 * Team health. Owner and admin see everyone; a manager or a member sees their own row. With
 * bucket "week" the screen covers the last 13 weeks; otherwise the month range. With team, the
 * rows are narrowed to the people on that team.
 */
export async function loadTeamTrends(
  slug: string,
  rangeKey: RangeKey,
  bucket: "month" | "week",
  team = "",
): Promise<Result<{ trends: TeamTrends }>> {
  if (team && !isId(team)) return { ok: false, error: "That filter is not valid. Reload the page." };
  const c = await reportContext(slug, "member");
  if (!c.ok) return c;
  const { db, ws, role } = c.ctx;
  const today = todayIn(ws.timezone);
  const months = monthRange(rangeKey, today);
  const weeks = weekRange(today, ws.weekStartsOn);
  const from = bucket === "week" ? weeks.from : months.from;
  const points = bucket === "week" ? weeks.weeks : months.months;
  try {
    const [weekly, periodic, memberMonths, logging, options, adjustments] = await timed(
      `team ${bucket === "week" ? "13 weeks" : rangeKey}`,
      Promise.all([
        rowsByYear<CapacitySql>(db, "trend_capacity", ws.id, from, today, { p_period: "week" }, ws.weekStartsOn),
        bucket === "week" ? Promise.resolve(null) : rpcRows<CapacitySql>(db, "trend_capacity", { p_ws: ws.id, p_from: from, p_to: today, p_period: "month" }),
        rpcRows<MemberMonthSql>(db, "trend_member_months", { p_ws: ws.id, p_from: from, p_to: today }),
        rpcRows<MemberLoggingSql>(db, "trend_member_logging", { p_ws: ws.id, p_from: from, p_to: today }),
        loadReportOptions(slug),
        loadCapacityAdjustments(db, ws.id, from, today),
      ]),
    );
    const health = buildTeamHealth({
      from,
      to: today,
      today,
      bucket,
      points,
      weekly,
      periodic: periodic ?? weekly,
      memberMonths,
      logging,
      targetPct: ws.billableTargetPct,
      adjustments,
    });
    const onTeam = team ? new Set(options.groups.teams.find((t) => t.id === team)?.memberIds ?? []) : null;
    return {
      ok: true,
      trends: {
        today,
        range: rangeKey,
        bucket,
        from,
        health: onTeam ? { ...health, rows: health.rows.filter((r) => onTeam.has(r.memberId)) } : health,
        team,
        teams: options.groups.teams.map((t) => ({ id: t.id, name: t.name, archived: t.archived })),
        avatars: Object.fromEntries(options.people.map((p) => [p.id, p.avatarUrl])),
        ownRowOnly: role === "member" || role === "manager",
      },
    };
  } catch (error) {
    console.error("Team trends failed", error);
    return { ok: false, error: "Team health could not be loaded. Try again." };
  }
}
