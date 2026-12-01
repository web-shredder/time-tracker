import type { Metadata } from "next";
import { sortTasks } from "@/domain/tasks/picker";
import type { TaskKind } from "@/domain/tasks/standard";
import { suggestTask } from "@/domain/tasks/suggest";
import { matchTemplate } from "@/domain/tasks/templates";
import { RUN_COLUMNS, runState, type RunRecord } from "@/server/harvest/progress";
import type { RunSummary } from "@/server/harvest-import";
import { pageAccess, readFailed } from "../../_manage/access";
import { ImportScreen } from "./ImportScreen";
import type { GroupOption, ImportPageData, MappingRow, RunView, StandardOption } from "./types";

export const metadata: Metadata = { title: "Import from Harvest" };

// Reads the session, so the page renders per request.
export const instant = false;

// The import reads every Harvest list and writes in one transaction within this limit, which
// also applies to the server actions this page calls (src/server/harvest/limits.ts).
export const maxDuration = 300;

const KIND_OF_GROUP: Record<string, TaskKind> = { client_work: "client", internal: "internal", time_off: "time_off" };

const toView = (row: RunRecord): RunView => ({
  ...row,
  state: runState(row),
  startedAt: row.started_at,
  finishedAt: row.finished_at,
  error: row.error,
  summary: (row.summary as RunSummary | null) ?? null,
});

export default async function ImportPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  // The import writes cost rates, which only an owner may see or change.
  const { m, db } = await pageAccess(slug, "owner");
  const ws = m.workspaceId;

  const [workspace, runs, finished, usage, mappingStatus, tasks, groups, members, imported] = await Promise.all([
    db.from("workspaces").select("deletion_requested_at").eq("id", ws).maybeSingle(),
    db.from("import_runs").select(RUN_COLUMNS).eq("workspace_id", ws).eq("dry_run", false).order("started_at", { ascending: false }).limit(1).returns<RunRecord[]>(),
    db
      .from("import_runs")
      .select("finished_at, summary")
      .eq("workspace_id", ws)
      .eq("status", "finished")
      .eq("dry_run", false)
      .order("finished_at", { ascending: false })
      .limit(1),
    db.rpc("imported_task_usage", { ws }),
    db.rpc("task_mapping_status", { ws }),
    db.from("tasks").select("id, name, description, group_id, sort_order, is_standard, archived_at").eq("workspace_id", ws).eq("is_standard", true).is("archived_at", null),
    db.from("task_groups").select("id, name, kind, sort_order").eq("workspace_id", ws).order("sort_order").order("name"),
    db.from("members").select("name, email, role, user_id, archived_at, harvest_id, removed_at").eq("workspace_id", ws),
    db.from("clients").select("id", { count: "exact", head: true }).eq("workspace_id", ws).not("harvest_id", "is", null),
  ]);
  for (const [what, r] of [
    ["the workspace", workspace],
    ["import runs", runs],
    ["import runs", finished],
    ["imported tasks", usage],
    ["task mapping", mappingStatus],
    ["tasks", tasks],
    ["task groups", groups],
    ["people", members],
    ["clients", imported],
  ] as const) {
    if (r.error) readFailed(what, r.error.message);
  }

  // Standard tasks and groups per kind, in picker order.
  const groupRows = groups.data ?? [];
  const groupById = new Map(groupRows.map((g) => [g.id as string, g]));
  const kindOfGroup = (id: string | null): TaskKind => KIND_OF_GROUP[String(groupById.get(id ?? "")?.kind ?? "client_work")] ?? "client";
  const standardTasks = sortTasks(
    (tasks.data ?? []).map((t) => ({
      id: t.id as string,
      name: t.name as string,
      description: (t.description as string | null) ?? null,
      group: (groupById.get(t.group_id as string)?.name as string | undefined) ?? null,
      groupId: t.group_id as string | null,
      groupOrder: (groupById.get(t.group_id as string)?.sort_order as number | undefined) ?? null,
      sortOrder: t.sort_order as number | null,
    })),
  );
  const standard: Record<TaskKind, StandardOption[]> = { client: [], internal: [], time_off: [] };
  const candidates: Record<TaskKind, { id: string; name: string; description: string | null }[]> = { client: [], internal: [], time_off: [] };
  for (const t of standardTasks) {
    const kind = kindOfGroup(t.groupId);
    standard[kind].push({ id: t.id, name: t.name, group: t.group ?? "" });
    candidates[kind].push({ id: t.id, name: t.name, description: t.description });
  }
  const groupOptions: Record<TaskKind, GroupOption[]> = { client: [], internal: [], time_off: [] };
  for (const g of groupRows) groupOptions[KIND_OF_GROUP[String(g.kind)] ?? "client"].push({ id: g.id as string, name: g.name as string });

  const rows: MappingRow[] = ((usage.data ?? []) as { task_id: string; name: string; kind: TaskKind | null; entries: number; minutes: number }[]).map((u) => {
    const kind = u.kind ?? "client";
    const s = suggestTask(u.name, kind, candidates[kind]);
    return {
      taskId: u.task_id,
      name: u.name,
      kind: u.kind,
      entries: Number(u.entries),
      minutes: Number(u.minutes),
      suggestion: s ? { targetId: s.id, via: s.via, matched: s.matched } : null,
    };
  });

  // The client work list can be swapped while no entry, original entry or timer uses it.
  const clientIds = standard.client.map((t) => t.id);
  let canSwapTemplate = clientIds.length > 0;
  if (canSwapTemplate) {
    const list = `(${clientIds.join(",")})`;
    const [used, timers] = await Promise.all([
      db.from("time_entries").select("id", { count: "exact", head: true }).eq("workspace_id", ws).or(`task_id.in.${list},original_task_id.in.${list}`),
      db.from("timers").select("member_id", { count: "exact", head: true }).eq("workspace_id", ws).in("task_id", clientIds),
    ]);
    if (used.error) readFailed("entries", used.error.message);
    canSwapTemplate = (used.count ?? 0) === 0 && (timers.count ?? 0) === 0;
  }

  // Next steps.
  const [retainers, clientsNoSite] = await Promise.all([
    db
      .from("projects")
      .select("id, retainer_terms(monthly_fee_cents)")
      .eq("workspace_id", ws)
      .eq("type", "retainer")
      .is("archived_at", null),
    db.from("clients").select("id", { count: "exact", head: true }).eq("workspace_id", ws).is("website_domain", null).is("archived_at", null),
  ]);
  if (retainers.error) readFailed("retainers", retainers.error.message);
  const people = (members.data ?? []).filter((p) => !p.removed_at);
  const roles = { owner: 0, admin: 0, manager: 0, member: 0 };
  for (const p of people) if (!p.archived_at) roles[p.role as keyof typeof roles]++;

  const status = mappingStatus.data as { created_at: string; detail: Record<string, number> } | null;
  const latestRow = runs.data?.[0] ?? null;
  const last = finished.data?.[0] ?? null;

  const data: ImportPageData = {
    latest: latestRow ? toView(latestRow) : null,
    lastFinished: last ? { finishedAt: last.finished_at as string, summary: (last.summary as RunSummary | null) ?? null } : null,
    imported: (imported.count ?? 0) > 0,
    tasks: {
      rows,
      standard,
      groups: groupOptions,
      mapping: status
        ? {
            createdAt: status.created_at,
            moved: Number(status.detail.entries_moved ?? 0),
            minutes: Number(status.detail.minutes_moved ?? 0),
            merged: Number(status.detail.tasks_merged ?? 0),
            kept: Number(status.detail.tasks_kept ?? 0),
          }
        : null,
      template: matchTemplate(standard.client.map((t) => t.name))?.key ?? null,
      canSwapTemplate,
    },
    next: {
      invited: people
        .filter((p) => p.harvest_id !== null && p.user_id === null && !p.archived_at)
        .map((p) => ({ name: p.name as string, email: p.email as string }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      placeholders: people.filter((p) => p.harvest_id !== null && p.user_id === null && p.archived_at).length,
      retainersWithoutFee: (retainers.data ?? []).filter(
        (p) => !((p.retainer_terms as { monthly_fee_cents: number | null }[] | null) ?? []).some((t) => t.monthly_fee_cents !== null),
      ).length,
      clientsWithoutWebsite: clientsNoSite.count ?? 0,
      roles,
    },
  };

  return <ImportScreen slug={slug} pendingDeletion={Boolean(workspace.data?.deletion_requested_at)} data={data} />;
}
