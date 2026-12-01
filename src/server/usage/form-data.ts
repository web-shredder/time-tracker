import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Membership } from "@/lib/session";
import { atLeast } from "../act";
import { logoUrl } from "../logos/url";

// The choices of the Add AI usage dialog: the active projects the person can add usage to, with
// their tasks; the people (managers and up may name someone else); the models of the price list
// and of earlier entries. Read with the person's own session.

export type UsageFormProject = {
  id: string;
  name: string;
  clientName: string;
  clientLogoUrl: string | null;
  tasks: { id: string; name: string }[];
};

export type UsageFormData = {
  projects: UsageFormProject[];
  people: { id: string; name: string }[];
  models: string[];
  me: string;
  canPickPerson: boolean;
};

type Row = {
  id: string;
  name: string;
  open_to_all: boolean;
  client: { name: string; logo_path: string | null } | null;
  project_tasks: { task: { id: string; name: string; archived_at: string | null } | null }[];
  project_members: { member_id: string; is_manager: boolean }[];
};

export async function loadUsageFormData(db: SupabaseClient, m: Membership): Promise<UsageFormData> {
  const [projects, people, prices, used] = await Promise.all([
    db
      .from("projects")
      .select("id, name, open_to_all, client:clients!inner(name, logo_path), project_tasks(task:tasks!inner(id, name, archived_at)), project_members(member_id, is_manager)")
      .eq("workspace_id", m.workspaceId)
      .is("archived_at", null)
      .neq("type", "time_off")
      .returns<Row[]>(),
    db.from("members").select("id, name, email").eq("workspace_id", m.workspaceId).is("archived_at", null).is("removed_at", null).order("name"),
    atLeast(m.role, "admin") ? db.from("model_prices").select("model").eq("workspace_id", m.workspaceId) : Promise.resolve({ data: [] as { model: string }[] }),
    db.from("usage_entries").select("model").eq("workspace_id", m.workspaceId).order("created_at", { ascending: false }).limit(500),
  ]);
  const all = atLeast(m.role, "admin");
  const rows = (projects.data ?? []).filter((p) => {
    if (all) return true;
    const mine = p.project_members.find((x) => x.member_id === m.memberId);
    return p.open_to_all || Boolean(mine);
  });
  const models = new Map<string, string>();
  for (const r of [...(prices.data ?? []), ...(used.data ?? [])]) {
    const name = String(r.model);
    if (!models.has(name.toLowerCase())) models.set(name.toLowerCase(), name);
  }
  return {
    projects: rows
      .map((p) => ({
        id: p.id,
        name: p.name,
        clientName: p.client?.name ?? "",
        clientLogoUrl: logoUrl(p.client?.logo_path),
        tasks: p.project_tasks
          .map((t) => t.task)
          .filter((t): t is { id: string; name: string; archived_at: string | null } => Boolean(t) && !t!.archived_at)
          .map((t) => ({ id: t.id, name: t.name }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      }))
      .filter((p) => p.tasks.length > 0)
      .sort((a, b) => a.clientName.localeCompare(b.clientName) || a.name.localeCompare(b.name)),
    people: (people.data ?? []).map((p) => ({ id: p.id as string, name: (p.name as string) || String(p.email) })),
    models: [...models.values()].sort(),
    me: m.memberId,
    canPickPerson: atLeast(m.role, "manager"),
  };
}
