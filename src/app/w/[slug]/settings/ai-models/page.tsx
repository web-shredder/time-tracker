import type { Metadata } from "next";
import { loadModelPrices } from "@/server/usage/actions";
import { pageAccess, readFailed } from "../../_manage/access";
import { AiModelsScreen } from "./AiModelsScreen";

export const metadata: Metadata = { title: "AI models" };

// Reads the session, so the page renders per request.
export const instant = false;

export default async function AiModelsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { m, db } = await pageAccess(slug, "admin");
  const loaded = await loadModelPrices(slug);
  if (!loaded.ok) readFailed("the price list", loaded.error);
  // Internal projects and their tasks, for "Record the assistant's usage on" (owner only).
  let internal: { id: string; name: string; tasks: { id: string; name: string }[] }[] = [];
  if (m.role === "owner") {
    const { data, error } = await db
      .from("projects")
      .select("id, name, project_tasks(task:tasks!inner(id, name, archived_at))")
      .eq("workspace_id", m.workspaceId)
      .eq("type", "internal")
      .is("archived_at", null)
      .order("name");
    if (error) readFailed("internal projects", error.message);
    internal = (data ?? []).map((p) => ({
      id: p.id as string,
      name: p.name as string,
      tasks: ((p.project_tasks ?? []) as unknown as { task: { id: string; name: string; archived_at: string | null } | null }[])
        .map((t) => t.task)
        .filter((t): t is { id: string; name: string; archived_at: string | null } => Boolean(t) && !t!.archived_at)
        .map((t) => ({ id: t.id, name: t.name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    }));
  }
  return (
    <AiModelsScreen
      slug={slug}
      prices={loaded.prices}
      settings={loaded.settings}
      canSetAssistant={loaded.canSetAssistant}
      unpricedModels={loaded.unpricedModels}
      internal={internal}
    />
  );
}
