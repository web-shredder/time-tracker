import "server-only";
import {
  buildForecast,
  FORECAST_WEEKS,
  type Forecast,
  type ForecastPersonInput,
  type ForecastRetainerInput,
  type ForecastTask,
  type HistoryTask,
} from "@/domain/asana/forecast";
import { monthOf, weekStartOf } from "@/domain/reports/dates";
import { todayIn } from "@/domain/week";
import { addDays } from "@/domain/zoned";
import { atLeast, type Result } from "../act";
import { loadCapacityReport } from "./capacity";
import { loadRetainersReport } from "./retainers";
import { loadBudgetRowsFor } from "./projects";
import { reportContext } from "./shared";

// The Forecast report: expected hours per person and per client for the next eight weeks from the
// open Asana tasks in linked Asana projects (src/domain/asana/forecast.ts). Everything is read with
// the person's own session: owners and admins see every linked project; a manager sees the tasks of
// the projects they manage, and only their own available hours (the Capacity report's rule).

export type ForecastStatus = "ok" | "not_connected" | "no_links";

export type ForecastResult = {
  status: ForecastStatus;
  forecast: Forecast | null;
  /** Linked tracker projects the forecast covers. */
  linkedProjects: number;
  /** The newest read of Asana, or null. */
  lastReadAt: string | null;
  /** True for owner and admin: they see everyone's available hours and can link projects. */
  seesEveryone: boolean;
};

const PAGE = 1000;

async function allRows<T>(query: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>, max = 20_000): Promise<T[]> {
  const out: T[] = [];
  for (;;) {
    const { data, error } = await query(out.length, out.length + PAGE - 1);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < PAGE || out.length >= max) return out;
  }
}

type LinkRow = { project_id: string; asana_project_gid: string };
type ProjectRow = { id: string; name: string; type: string; client: { id: string; name: string } | null };
type TaskRow = {
  asana_project_gid: string;
  asana_task_gid: string;
  name: string;
  assignee_email: string | null;
  assignee_name: string | null;
  due_on: string | null;
  start_on: string | null;
  completed: boolean;
  estimate_minutes: number | null;
  section_name: string | null;
  permalink_url: string | null;
  fetched_at: string;
};

export async function loadForecast(slug: string): Promise<Result<{ result: ForecastResult }>> {
  const c = await reportContext(slug, "manager");
  if (!c.ok) return c;
  const { db, ws, role, m } = c.ctx;
  const seesEveryone = atLeast(role, "admin");
  const today = todayIn(ws.timezone);
  const first = weekStartOf(today, ws.weekStartsOn);
  const last = addDays(first, FORECAST_WEEKS * 7 - 1);
  try {
    let links = await allRows<LinkRow>((a, b) =>
      db.from("project_asana_links").select("project_id, asana_project_gid").eq("workspace_id", ws.id).order("project_id").order("asana_project_gid").range(a, b),
    );
    if (!seesEveryone) {
      // A manager: the projects they manage, not the ones they only log to.
      const { data } = await db.from("project_members").select("project_id").eq("workspace_id", ws.id).eq("member_id", m.memberId).eq("is_manager", true);
      const managed = new Set((data ?? []).map((r) => r.project_id as string));
      links = links.filter((l) => managed.has(l.project_id));
    }
    if (links.length === 0) {
      let status: ForecastStatus = "no_links";
      if (seesEveryone) {
        const { data } = await db.rpc("asana_connection_status", { p_ws: ws.id });
        if (!Array.isArray(data) || data.length === 0) status = "not_connected";
      }
      return { ok: true, result: { status, forecast: null, linkedProjects: 0, lastReadAt: null, seesEveryone } };
    }

    const projectIds = [...new Set(links.map((l) => l.project_id))];
    const gids = [...new Set(links.map((l) => l.asana_project_gid))];
    // An Asana project linked to several tracker projects counts once, for the first of them.
    const projectOfGid = new Map<string, string>();
    for (const l of links) if (!projectOfGid.has(l.asana_project_gid)) projectOfGid.set(l.asana_project_gid, l.project_id);

    const [projectsRes, tasks, minutesRes, membersRes, holidaysRes, capacity, retainers] = await Promise.all([
      db.from("projects").select("id, name, type, client:clients!inner(id, name)").in("id", projectIds).returns<ProjectRow[]>(),
      allRows<TaskRow>((a, b) =>
        db
          .from("asana_tasks")
          .select("asana_project_gid, asana_task_gid, name, assignee_email, assignee_name, due_on, start_on, completed, estimate_minutes, section_name, permalink_url, fetched_at")
          .eq("workspace_id", ws.id)
          .in("asana_project_gid", gids)
          .order("asana_project_gid")
          .order("asana_task_gid")
          .range(a, b),
      ),
      db.rpc("asana_task_minutes", { p_ws: ws.id }),
      db.from("members").select("id, name, email").eq("workspace_id", ws.id).is("archived_at", null).is("removed_at", null).eq("tracks_time", true).order("name"),
      db.from("workspace_holidays").select("holiday_on").eq("workspace_id", ws.id).gte("holiday_on", today).lte("holiday_on", last),
      loadCapacityReport(slug, { from: first, to: last, period: "week" }),
      loadRetainersReport(slug, monthOf(today)),
    ]);
    if (projectsRes.error) throw new Error(projectsRes.error.message);
    if (minutesRes.error) throw new Error(minutesRes.error.message);
    if (membersRes.error) throw new Error(membersRes.error.message);

    const projects = new Map((projectsRes.data ?? []).map((p) => [p.id, p]));
    const loggedByTaskProject = new Map<string, number>();
    for (const r of (minutesRes.data ?? []) as { asana_task_gid: string; project_id: string; minutes: number | string }[]) {
      loggedByTaskProject.set(`${r.asana_task_gid}|${r.project_id}`, Number(r.minutes));
    }

    const open: ForecastTask[] = [];
    const history: HistoryTask[] = [];
    const seenOpen = new Set<string>();
    let lastReadAt: string | null = null;
    for (const t of tasks) {
      if (!lastReadAt || t.fetched_at > lastReadAt) lastReadAt = t.fetched_at;
      const projectId = projectOfGid.get(t.asana_project_gid);
      const p = projectId ? projects.get(projectId) : undefined;
      if (!p) continue;
      if (t.completed) {
        const logged = loggedByTaskProject.get(`${t.asana_task_gid}|${p.id}`) ?? 0;
        if (logged > 0) history.push({ projectId: p.id, sectionName: t.section_name, loggedMinutes: logged });
        continue;
      }
      // A task in two linked Asana projects counts once.
      if (seenOpen.has(t.asana_task_gid)) continue;
      seenOpen.add(t.asana_task_gid);
      open.push({
        gid: t.asana_task_gid,
        name: t.name,
        permalinkUrl: t.permalink_url,
        projectId: p.id,
        projectName: p.name,
        projectType: p.type,
        clientId: p.client?.id ?? "",
        clientName: p.client?.name ?? "",
        sectionName: t.section_name,
        assigneeEmail: t.assignee_email,
        assigneeName: t.assignee_name,
        dueOn: t.due_on,
        startOn: t.start_on,
        estimateMinutes: t.estimate_minutes,
      });
    }

    const availability = new Map<string, Record<string, number | null>>();
    if (capacity.ok) {
      const starts = capacity.report.periods.map((p) => p.start);
      for (const row of capacity.report.people) {
        const byWeek: Record<string, number | null> = {};
        row.cells.forEach((cell, i) => {
          byWeek[starts[i]] = cell && row.tracksTime ? cell.availableMinutes : null;
        });
        availability.set(row.memberId, byWeek);
      }
    }
    const people: ForecastPersonInput[] = (membersRes.data ?? []).map((p) => ({
      memberId: p.id as string,
      name: ((p.name as string | null) || (p.email as string)) ?? "",
      email: (p.email as string) ?? "",
      availableByWeek: availability.get(p.id as string) ?? {},
    }));

    const retainerInputs: ForecastRetainerInput[] = retainers.ok
      ? retainers.report.rows
          .filter((r) => projectIds.includes(r.projectId))
          .map((r) => ({
            projectId: r.projectId,
            projectName: r.projectName,
            clientId: r.clientId,
            clientName: r.clientName,
            remainingMinutes: r.status === "no_hours" ? null : r.allottedMinutes - r.usedMinutes,
          }))
      : [];

    // Fixed-fee and hourly projects with an hours budget: the budget left to date (owner, admin, and a
    // manager for the projects they manage; report_project_budgets decides).
    const budgetRows = await loadBudgetRowsFor(db, ws.id, today, m.role, null);
    const projectInputs = budgetRows
      .filter((r) => projectIds.includes(r.projectId))
      .map((r) => ({ projectId: r.projectId, projectName: r.projectName, clientId: r.clientId, clientName: r.clientName, remainingMinutes: r.remainingMinutes }));

    const forecast = buildForecast({
      today,
      weekStartsOn: ws.weekStartsOn,
      holidays: (holidaysRes.data ?? []).map((h) => String(h.holiday_on).slice(0, 10)),
      tasks: open,
      history,
      people,
      retainers: retainerInputs,
      projects: projectInputs,
    });
    // People with nothing expected and no visible hours are left out of a manager's view.
    if (!seesEveryone) forecast.people = forecast.people.filter((p) => p.expected > 0 || p.memberId === m.memberId);
    return { ok: true, result: { status: "ok", forecast, linkedProjects: projectIds.length, lastReadAt, seesEveryone } };
  } catch (error) {
    console.error("Forecast failed", error instanceof Error ? error.message : error);
    return { ok: false, error: "The forecast could not be loaded. Try again." };
  }
}
