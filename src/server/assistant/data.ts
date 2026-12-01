import "server-only";
import { listEntries, pickerFor } from "@/server/entries";
import { listMissingTime, loadCapacityReport } from "@/server/reports/capacity";
import { loadEfficiencyReport } from "@/server/reports/efficiency";
import { loadReportOptions } from "@/server/reports/options";
import { loadRenewalsReport } from "@/server/reports/renewals";
import { loadRetainersReport } from "@/server/reports/retainers";
import { loadTimeEntries, loadTimeReport } from "@/server/reports/time";
import { context } from "@/server/act";
import { loadGroups } from "@/server/group-data";
import type { AskData } from "./agents/ask";
import type { LogData } from "./agents/log";

// The agents' reads, bound to the workspace slug and the signed-in person. Every function here
// is an existing loader or server action that finds the caller's membership from the slug and
// reads with the caller's own Supabase session, so row-level security and the role rules decide
// what comes back. The member id is the caller's own, from the session.

export function logData(slug: string, memberId: string): LogData {
  return {
    async projects() {
      const r = await pickerFor(slug, memberId);
      return r.ok ? { ok: true, value: { projects: r.projects, labels: r.labels } } : r;
    },
    async entries(from, to) {
      const r = await listEntries(slug, memberId, from, to);
      return r.ok ? { ok: true, value: r.entries } : r;
    },
  };
}

export function askData(slug: string): AskData {
  return {
    async options() {
      try {
        return { ok: true, value: await loadReportOptions(slug) };
      } catch {
        return { ok: false, error: "The lists could not be loaded. Try again." };
      }
    },
    async timeGroups(filter, groupBy, thenBy) {
      const r = await loadTimeReport(slug, { filter, groupBy, thenBy, limit: 1 });
      return r.ok ? { ok: true, value: r.report.groups } : r;
    },
    async timeEntries(filter, offset, limit) {
      const r = await loadTimeEntries(slug, filter, { offset, limit, sort: "date", desc: true });
      return r.ok ? { ok: true, value: r.entries } : r;
    },
    async retainers(month) {
      const r = await loadRetainersReport(slug, month);
      return r.ok ? { ok: true, value: r.report } : r;
    },
    async capacity(from, to, period) {
      const r = await loadCapacityReport(slug, { from, to, period });
      return r.ok ? { ok: true, value: r.report } : r;
    },
    async efficiency(fromMonth, toMonth) {
      const r = await loadEfficiencyReport(slug, { fromMonth, toMonth });
      return r.ok ? { ok: true, value: r.report } : r;
    },
    async missingTime(weekStart) {
      const r = await listMissingTime(slug, weekStart);
      // People with "Tracks time" off are not on the missing-time list.
      return r.ok ? { ok: true, value: { weekStart: r.weekStart, weekEnd: r.weekEnd, people: r.people.filter((p) => p.tracksTime) } } : r;
    },
    async contracts() {
      const r = await loadRenewalsReport(slug);
      return r.ok ? { ok: true, value: r.report } : r;
    },
    async groups() {
      const c = await context(slug);
      if (!c.ok) return c;
      try {
        return { ok: true, value: await loadGroups(c.ctx.db, c.ctx.m.workspaceId) };
      } catch {
        return { ok: false, error: "The groups could not be loaded. Try again." };
      }
    },
  };
}
