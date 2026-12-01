import type { Metadata } from "next";
import { todayIn } from "@/domain/week";
import { atLeast } from "@/server/act";
import { loadClientList, loadProjectList } from "@/server/lists";
import { loadWorkspace } from "@/server/time-data";
import { pageAccess } from "../_manage/access";
import { ClientsScreen, type ClientRow } from "./ClientsScreen";

export const metadata: Metadata = { title: "Clients" };

// Reads the session, so the page renders per request.
export const instant = false;

export default async function ClientsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { m, db } = await pageAccess(slug, "manager");
  const workspace = await loadWorkspace(db, m.workspaceId);
  const today = todayIn(workspace.timezone);
  const [clients, projects] = await Promise.all([loadClientList(db, m.workspaceId), loadProjectList(db, m.workspaceId, today)]);

  // Per client, from the same list query as the Projects screen: hours this month, the last entry
  // and this month's fees of its active projects (billed amounts, else retainers' standing fees).
  const sums = new Map<string, { month: number; last: string | null; fees: number | null }>();
  for (const p of projects) {
    const s = sums.get(p.clientId) ?? { month: 0, last: null, fees: null };
    s.month += p.monthMinutes;
    if (p.lastEntryOn && (!s.last || p.lastEntryOn > s.last)) s.last = p.lastEntryOn;
    if (!p.archived && p.monthlyFeeCents !== null) s.fees = (s.fees ?? 0) + p.monthlyFeeCents;
    sums.set(p.clientId, s);
  }
  const rows: ClientRow[] = clients.map((c) => {
    const s = sums.get(c.id);
    return { ...c, monthMinutes: s?.month ?? 0, lastEntryOn: s?.last ?? null, monthlyFeesCents: s?.fees ?? null };
  });
  return <ClientsScreen slug={slug} rows={rows} today={today} seesFees={atLeast(m.role, "manager")} role={m.role} />;
}
