import type { BillingAskData } from "./agents/ask-billing";
import { billingContext } from "@/server/invoicing/context";
import { listInvoices, loadUninvoiced, type InvoiceFilter } from "@/server/invoicing/invoices";
import { listEstimates } from "@/server/invoicing/estimates";
import { groupExpenses, listExpenses } from "@/server/invoicing/expenses";
import "server-only";
import { listEntries, pickerFor } from "@/server/entries";
import { suggestionsFor } from "@/domain/gcal/suggest";
import { getCalendarData } from "@/server/calendar/actions";
import { calendarEnabled } from "@/server/calendar/config";
import { loadWorkspace, membershipFor } from "@/server/time-data";
import { todayIn } from "@/domain/week";
import { createServerSupabase } from "@/lib/supabase/server";
import { listMissingTime, loadCapacityReport } from "@/server/reports/capacity";
import { loadEfficiencyReport } from "@/server/reports/efficiency";
import { loadReportOptions } from "@/server/reports/options";
import { loadRenewalsReport } from "@/server/reports/renewals";
import { loadRetainersReport } from "@/server/reports/retainers";
import { loadTimeEntries, loadTimeReport } from "@/server/reports/time";
import { context } from "@/server/act";
import { loadGroups } from "@/server/group-data";
import { listUsage } from "@/server/usage/actions";
import { loadAsanaTasks } from "@/server/asana/actions";
import { loadForecast } from "@/server/reports/forecast";
import { loadProjectsReport } from "@/server/reports/projects";
import type { AskData } from "./agents/ask";
import type { LogData } from "./agents/log";

// The agents' reads, bound to the workspace slug and the signed-in person. Every function here
// is an existing loader or server action that finds the caller's membership from the slug and
// reads with the caller's own Supabase session, so row-level security and the role rules decide
// what comes back. The member id is the caller's own, from the session.

export function logData(slug: string, memberId: string): LogData {
  return {
    async asanaTasks(projectId) {
      const r = await loadAsanaTasks(slug, projectId);
      return r.ok ? { ok: true, value: { linked: r.linked, tasks: r.tasks } } : r;
    },
    async projects() {
      const r = await pickerFor(slug, memberId);
      return r.ok ? { ok: true, value: { projects: r.projects, labels: r.labels } } : r;
    },
    async entries(from, to) {
      const r = await listEntries(slug, memberId, from, to);
      return r.ok ? { ok: true, value: r.entries } : r;
    },
    // The person's own calendar, through the same server action and pure rules as the Time screen.
    ...(calendarEnabled()
      ? {
          async calendar(from: string, to: string) {
            const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
            if (!(days >= 0 && days <= 31)) return { ok: false as const, error: "Choose at most 31 days." };
            const [cal, entries, picker] = await Promise.all([getCalendarData(slug, from, to, "auto"), listEntries(slug, memberId, from, to), pickerFor(slug, memberId)]);
            if (!cal.ok) return cal;
            if (!entries.ok) return entries;
            if (!picker.ok) return picker;
            const membership = await membershipFor(slug);
            if (!membership) return { ok: false as const, error: "You are not a member of this workspace." };
            const workspace = await loadWorkspace(await createServerSupabase(), membership.workspaceId);
            const usable = new Map(picker.projects.map((p) => [p.id, new Set(p.tasks.map((t) => t.id))]));
            const suggestions =
              cal.data.status === "connected"
                ? suggestionsFor({
                    events: cal.data.events,
                    entries: entries.entries.map((e) => ({ id: e.id, entryDate: e.entryDate, start: e.start, end: e.end, minutes: e.minutes, calendarEventId: e.calendar?.eventId ?? null, calendarId: e.calendar?.calendarId ?? null })),
                    rules: cal.data.rules,
                    prefs: cal.data.prefs,
                    timezone: workspace.timezone,
                    from,
                    to,
                    usable: (p, t) => usable.get(p)?.has(t) === true,
                  })
                : [];
            return { ok: true as const, value: { status: cal.data.status, suggestions, labels: picker.labels } };
          },
        }
      : {}),
  };
}

export function askData(slug: string): AskData {
  return {
    billing: billingData(slug),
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
    async usage(from, to) {
      const r = await listUsage(slug, { from, to });
      return r.ok ? { ok: true, value: r.rows } : r;
    },
    async asanaTasks(projectId) {
      const r = await loadAsanaTasks(slug, projectId);
      return r.ok ? { ok: true, value: { linked: r.linked, tasks: r.tasks } } : r;
    },
    async projects(projectGroupIds) {
      const r = await loadProjectsReport(slug, projectGroupIds);
      return r.ok ? { ok: true, value: r.report } : r;
    },
    async forecast() {
      const r = await loadForecast(slug);
      return r.ok ? { ok: true, value: { status: r.result.status, forecast: r.result.forecast } } : r;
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

/** Ask's invoice, estimate, uninvoiced and expense reads, each through the shared functions with the person's session. */
function billingData(slug: string): BillingAskData {
  const fail = (error: string) => ({ ok: false as const, error });
  return {
    async invoices(f) {
      const c = await billingContext(slug, "invoices");
      if (!c.ok) return c;
      const r = await listInvoices(c.ctx, { state: (f.state as InvoiceFilter["state"]) ?? "all", clientId: f.clientId, from: f.from, to: f.to });
      if (!r.ok) return r;
      if (r.invoices.length === 0 && c.ctx.role === "member") return fail("Invoices are for owners and admins.");
      return { ok: true, value: r.invoices.map((i) => ({ id: i.id, number: i.number, client: i.client_name, issueDate: i.issue_date, dueDate: i.due_date, state: i.state, totalCents: i.total_cents, dueCents: i.due_cents, currency: i.currency })) };
    },
    async estimates(f) {
      const c = await billingContext(slug, "estimates");
      if (!c.ok) return c;
      const r = await listEstimates(c.ctx, { state: (f.state as "draft") ?? "all", clientId: f.clientId });
      if (!r.ok) return r;
      return { ok: true, value: r.estimates.map((e) => ({ id: e.id, number: e.number, client: e.client_name, issueDate: e.issue_date, state: e.state, totalCents: e.total_cents, currency: e.currency })) };
    },
    async uninvoiced() {
      const c = await billingContext(slug, "invoices", "admin");
      if (!c.ok) return c;
      const ws = await loadWorkspace(c.ctx.db, c.ctx.workspaceId);
      const r = await loadUninvoiced(c.ctx, todayIn(ws.timezone));
      if (!r.ok) return r;
      return {
        ok: true,
        value: r.rows.map((x) => ({
          client: x.clientName,
          project: x.projectName,
          type: x.projectType,
          hours: Math.round((x.minutes / 60) * 100) / 100,
          amountCents: (x.timeCents ?? 0) + (x.retainerCents ?? 0) + (x.feeLeftCents ?? 0),
          expenseCents: x.expenseCents,
          months: x.retainerMonths,
        })),
      };
    },
    async expenses(f) {
      const c = await billingContext(slug, "expenses");
      if (!c.ok) return c;
      const r = await listExpenses(c.ctx, { from: f.from, to: f.to });
      if (!r.ok) return r;
      const groups = groupExpenses(r.expenses, f.groupBy);
      return { ok: true, value: { groups: groups.map((g) => ({ name: g.name, count: g.count, cents: g.cents, billableCents: g.billableCents })), totalCents: r.expenses.reduce((s, x) => s + x.amount_cents, 0), count: r.expenses.length } };
    },
  };
}
