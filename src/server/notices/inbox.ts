import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logoUrl } from "../logos/url";
import { readModules } from "../invoicing/context";

// The notices control in the top bar: the caller's notices that are not dismissed and not
// resolved (migration 0031: the contract was renewed, ended or replaced, or its dates changed),
// newest first.

export type InboxNotice = {
  id: string;
  kind: string;
  title: string;
  body: string;
  dueOn: string;
  createdAt: string;
  read: boolean;
  projectId: string;
  /** For an invoice notice (migration 0055): the invoice it is about. */
  invoiceId: string | null;
  projectName: string;
  clientName: string;
  clientId: string;
  clientLogoUrl: string | null;
};

export type Inbox = { notices: InboxNotice[]; unread: number; receivesNotices: boolean };

type Row = {
  notice_id: string;
  read_at: string | null;
  notice: {
    kind: string;
    title: string;
    body: string;
    due_on: string;
    created_at: string;
    project_id: string | null;
    invoice_id?: string | null;
    project: { name: string; client: { id: string; name: string; logo_path: string | null } | null } | null;
  } | null;
};

const LIMIT = 40;

/**
 * The caller's notices. receivesNotices is true for owners and admins, and for anyone who has
 * received a notice, so the control stays away from people notices never reach.
 */
export async function loadInbox(db: SupabaseClient, workspaceId: string, memberId: string, role: string): Promise<Inbox> {
  const [{ data, error }, { count, error: countError }] = await Promise.all([
    db
      .from("notice_reads")
      .select(
        "notice_id, read_at, notice:notices!inner(*, project:projects(name, client:clients(id, name, logo_path)))",
      )
      .eq("workspace_id", workspaceId)
      .eq("member_id", memberId)
      .is("dismissed_at", null)
      .is("notice.resolved_at", null)
      .order("created_at", { ascending: false })
      .limit(LIMIT)
      .returns<Row[]>(),
    db
      .from("notice_reads")
      .select("notice_id, notice:notices!inner(resolved_at)", { count: "exact", head: true })
      .eq("workspace_id", workspaceId)
      .eq("member_id", memberId)
      .is("dismissed_at", null)
      .is("read_at", null)
      .is("notice.resolved_at", null),
  ]);
  if (error || countError) {
    console.error("Could not read notices", (error ?? countError)?.message);
    return { notices: [], unread: 0, receivesNotices: role === "owner" || role === "admin" };
  }
  // Invoice notices show only while the Invoices module is on.
  const invoicesOn = (data ?? []).some((r) => r.notice?.kind.startsWith("invoice_")) ? (await readModules(db, workspaceId)).invoices : false;
  const notices = (data ?? [])
    .filter((r) => r.notice && (invoicesOn || !r.notice.kind.startsWith("invoice_")))
    .map((r) => {
      const n = r.notice!;
      return {
        id: r.notice_id,
        kind: n.kind,
        title: n.title,
        body: n.body,
        dueOn: n.due_on,
        createdAt: n.created_at,
        read: r.read_at !== null,
        projectId: n.project_id ?? "",
        invoiceId: n.invoice_id ?? null,
        projectName: n.project?.name ?? "",
        clientName: n.project?.client?.name ?? "",
        clientId: n.project?.client?.id ?? "",
        clientLogoUrl: logoUrl(n.project?.client?.logo_path ?? null),
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  let receives = role === "owner" || role === "admin" || notices.length > 0;
  if (!receives) {
    const { count: any } = await db
      .from("notice_reads")
      .select("notice_id", { count: "exact", head: true })
      .eq("workspace_id", workspaceId)
      .eq("member_id", memberId);
    receives = (any ?? 0) > 0;
  }
  return { notices, unread: count ?? 0, receivesNotices: receives };
}
