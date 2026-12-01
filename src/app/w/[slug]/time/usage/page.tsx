import type { Metadata } from "next";
import { monthEndOf, monthOf } from "@/domain/reports/dates";
import { todayIn } from "@/domain/week";
import { isIsoDate } from "@/domain/zoned";
import { listUsage } from "@/server/usage/actions";
import { loadUsageFormData } from "@/server/usage/form-data";
import { logoUrl } from "@/server/logos/url";
import { pageAccess, readFailed } from "../../_manage/access";
import { UsageList } from "./UsageList";

export const metadata: Metadata = { title: "AI usage" };

// Reads the session and the query string, so the page renders per request.
export const instant = false;

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : "");

export default async function UsagePage({ params, searchParams }: PageProps<"/w/[slug]/time/usage">) {
  const { slug } = await params;
  const query = await searchParams;
  const { m, db } = await pageAccess(slug, "member");
  const { data: ws } = await db.from("workspaces").select("timezone").eq("id", m.workspaceId).single();
  const today = todayIn((ws?.timezone as string) ?? "UTC");
  let from = one(query.from);
  let to = one(query.to);
  if (!isIsoDate(from)) from = monthOf(today);
  if (!isIsoDate(to)) to = monthEndOf(from);
  if (to < from) to = from;
  const project = one(query.project);
  const client = one(query.client);
  const model = one(query.model);
  // Keys the Time report links with: a task, a task group, a person, and the Asana task.
  const task = one(query.task);
  const taskGroup = one(query.taskgroup);
  const person = one(query.person);
  const asana = one(query.asana);
  const asanaTask = one(query.asanatask);

  const [loaded, form, clientRows] = await Promise.all([
    listUsage(slug, { from, to, projectIds: project ? [project] : [], clientIds: client ? [client] : [], model: model || null }),
    loadUsageFormData(db, m),
    db.from("clients").select("id, logo_path").eq("workspace_id", m.workspaceId),
  ]);
  const logos: Record<string, string | null> = Object.fromEntries((clientRows.data ?? []).map((c) => [c.id as string, logoUrl(c.logo_path as string | null)]));
  if (!loaded.ok) readFailed("AI usage", loaded.error);
  let rows = loaded.rows;
  if (task) rows = rows.filter((r) => r.taskId === task);
  if (taskGroup) {
    const { data } = await db.from("tasks").select("id").eq("workspace_id", m.workspaceId).eq("group_id", taskGroup);
    const ids = new Set((data ?? []).map((t) => t.id as string));
    rows = rows.filter((r) => ids.has(r.taskId));
  }
  if (person) rows = rows.filter((r) => r.memberId === person);
  if (asana === "with") rows = rows.filter((r) => r.asanaTaskGid !== null);
  if (asana === "without") rows = rows.filter((r) => r.asanaTaskGid === null);
  if (asanaTask) rows = rows.filter((r) => r.asanaTaskGid === asanaTask);
  const narrowed = Boolean(task || taskGroup || person || asana || asanaTask);

  return (
    <UsageList
      slug={slug}
      role={m.role}
      viewerId={m.memberId}
      today={today}
      filter={{ from, to, project: project || null, client: client || null, model: model || null }}
      rows={rows}
      narrowed={narrowed}
      logos={logos}
      form={form}
    />
  );
}
