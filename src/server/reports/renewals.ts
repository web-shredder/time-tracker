import "server-only";
import { buildRenewalsReport, type ContractInputRow, type RenewalsReport } from "@/domain/reports/renewals";
import { todayIn } from "@/domain/week";
import { atLeast, type Result } from "../act";
import { logoUrl } from "../logos/url";
import { reportContext } from "./shared";

export type { RenewalRow, RenewalsReport } from "@/domain/reports/renewals";

/**
 * The Renewals report. Owner, admin and manager. Reads with the caller's own client: row-level
 * security returns contracts on the projects the caller may edit (every project for owner and
 * admin, managed projects for a manager), and monthly fees from retainer_terms under its own
 * policies. Today is the workspace's date.
 */
export async function loadRenewalsReport(slug: string): Promise<Result<{ report: RenewalsReport }>> {
  const c = await reportContext(slug, "manager");
  if (!c.ok) return c;
  const { db, ws, m, role } = c.ctx;
  const today = todayIn(ws.timezone);
  try {
    const [contracts, projects, clients, people, terms, managed] = await Promise.all([
      db
        .from("project_contracts")
        .select("id, project_id, starts_on, ends_on, renewal, renewal_term_months, notice_days, owner_member_id")
        .eq("workspace_id", ws.id),
      db.from("projects").select("id, name, type, client_id, archived_at").eq("workspace_id", ws.id),
      db.from("clients").select("id, name, logo_path").eq("workspace_id", ws.id),
      db.from("members").select("id, name, email, avatar_url").eq("workspace_id", ws.id),
      db.from("retainer_terms").select("project_id, effective_from, monthly_fee_cents").eq("workspace_id", ws.id).lte("effective_from", today),
      db.from("project_members").select("project_id").eq("workspace_id", ws.id).eq("member_id", m.memberId).eq("is_manager", true),
    ]);
    for (const r of [contracts, projects, clients, people, terms, managed]) {
      if (r.error) throw new Error(r.error.message);
    }
    const clientById = new Map((clients.data ?? []).map((x) => [x.id as string, x]));
    const fee = new Map<string, { from: string; cents: number | null }>();
    for (const t of terms.data ?? []) {
      const prev = fee.get(t.project_id as string);
      if (!prev || (t.effective_from as string) > prev.from) {
        fee.set(t.project_id as string, { from: t.effective_from as string, cents: (t.monthly_fee_cents as number | null) ?? null });
      }
    }
    const managedIds = new Set((managed.data ?? []).map((r) => r.project_id as string));
    const editable = (id: string) => atLeast(role, "admin") || managedIds.has(id);
    const report = buildRenewalsReport({
      today,
      contracts: (contracts.data ?? []).map(
        (r): ContractInputRow => ({
          id: r.id as string,
          projectId: r.project_id as string,
          startsOn: r.starts_on as string,
          endsOn: (r.ends_on as string | null) ?? null,
          renewal: r.renewal as ContractInputRow["renewal"],
          renewalTermMonths: (r.renewal_term_months as number | null) ?? null,
          noticeDays: r.notice_days as number,
          ownerMemberId: (r.owner_member_id as string | null) ?? null,
        }),
      ),
      projects: (projects.data ?? []).map((p) => {
        const client = clientById.get(p.client_id as string);
        return {
          id: p.id as string,
          name: p.name as string,
          type: p.type as string,
          clientId: p.client_id as string,
          clientName: (client?.name as string) ?? "",
          clientLogoUrl: logoUrl((client?.logo_path as string | null) ?? null),
          archived: p.archived_at !== null,
        };
      }),
      people: (people.data ?? []).map((p) => ({
        id: p.id as string,
        name: (p.name as string) || (p.email as string),
        avatarUrl: (p.avatar_url as string | null) ?? null,
      })),
      feeFor: (id) => fee.get(id)?.cents ?? null,
      editable,
    });
    return { ok: true, report };
  } catch (error) {
    console.error("Renewals report failed", error instanceof Error ? error.message : error);
    return { ok: false, error: "The renewals report could not be loaded. Try again." };
  }
}
