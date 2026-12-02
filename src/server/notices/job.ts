// The daily notices job. For each workspace, in that workspace's time zone, it calls
// public.run_contract_notices (migration 0015), which rolls auto contracts forward and creates the
// notices due that day, then tries to email each new notice's recipients. Workspaces are
// processed one at a time and independently: a failure is recorded for that workspace and the
// job moves on. Safe to run twice on one day: the database keys renewals and notices so a rerun
// adds nothing, and an email is tried once per recipient (notice_reads.email_status). Inside a
// workspace, one contract that fails is reported as a "failed" action and the rest still run.
//
// Called by the cron route (src/app/api/cron/notices/route.ts) and scripts/run-notices.ts, each
// with a service-role client. No "server-only" import, so the script runs under plain tsx.

import type { SupabaseClient } from "@supabase/supabase-js";
import { todayIn } from "@/domain/week";
import { deliveryRecord, emailConfig, idempotencyKey, sendNoticeEmail, type EmailConfig, type NoticeEmailInput, type NoticeKind } from "./email";

export type JobAction = {
  /** "failed": this contract could not be renewed or noticed; title holds the error. */
  action: "renewed" | "notice" | "failed";
  /** Null for a project budget or end date notice. */
  contractId: string | null;
  projectId: string;
  noticeId: string | null;
  kind: NoticeKind | null;
  milestone: number | null;
  dueOn: string;
  title: string;
  recipients: number | null;
};

export type WorkspaceRun = {
  slug: string;
  today: string;
  ok: boolean;
  error?: string;
  actions: JobAction[];
  emails: EmailTally;
};

export type EmailTally = {
  tried: number;
  sent: number;
  noProvider: number;
  pending: number;
  failed: number;
  /** Rows left in 'sending' by an earlier run, now marked 'unconfirmed' and not resent. */
  unconfirmed: number;
  stopped: boolean;
};

/** Minutes a row may stay in 'sending' before the next run treats its result as unknown. */
export const SENDING_STALE_MINUTES = 10;

export type JobOptions = {
  db: SupabaseClient;
  /** The app's origin for links in emails, such as https://example.vercel.app. */
  baseUrl: string;
  /** Run as if today were this date (YYYY-MM-DD) in every workspace. */
  date?: string;
  /** Only this workspace. */
  slug?: string;
  dryRun?: boolean;
  /** For tests: the email provider settings (default: from the environment) and fetch. */
  email?: { config?: EmailConfig | null; fetch?: typeof fetch; pauseMs?: number; now?: () => Date };
};

type SqlAction = {
  action: string;
  contract_id: string | null;
  project_id: string;
  notice_id: string | null;
  kind: string | null;
  milestone: number | null;
  due_on: string;
  title: string;
  recipients: number | null;
};

export async function runNoticesJob(opts: JobOptions): Promise<WorkspaceRun[]> {
  let query = opts.db.from("workspaces").select("id, slug, timezone").order("slug");
  if (opts.slug) query = query.eq("slug", opts.slug);
  const { data: workspaces, error } = await query;
  if (error) throw new Error(`Could not read workspaces: ${error.message}`);
  if (opts.slug && !workspaces?.length) throw new Error(`No workspace with slug "${opts.slug}".`);

  const runs: WorkspaceRun[] = [];
  for (const ws of workspaces ?? []) {
    const today = opts.date ?? todayIn(ws.timezone as string);
    const run: WorkspaceRun = { slug: ws.slug as string, today, ok: true, actions: [], emails: { tried: 0, sent: 0, noProvider: 0, pending: 0, failed: 0, unconfirmed: 0, stopped: false } };
    try {
      const { data, error: rpcError } = await opts.db.rpc("run_contract_notices", {
        p_ws: ws.id,
        p_today: today,
        p_dry_run: opts.dryRun === true,
      });
      if (rpcError) throw new Error(rpcError.message);
      // Project budget and end date notices (migration 0049): 80 percent and over the hours budget,
      // and 7 days before the end date. Emailed only when the workspace turns that on.
      const { data: budgetData, error: budgetError } = await opts.db.rpc("run_project_budget_notices", {
        p_ws: ws.id,
        p_today: today,
        p_dry_run: opts.dryRun === true,
      });
      if (budgetError) throw new Error(budgetError.message);
      run.actions = ([...((data ?? []) as SqlAction[]), ...((budgetData ?? []) as SqlAction[])]).map((a) => ({
        action: a.action === "renewed" || a.action === "failed" ? a.action : "notice",
        contractId: a.contract_id,
        projectId: a.project_id,
        noticeId: a.notice_id,
        kind: (a.kind as NoticeKind | null) ?? null,
        milestone: a.milestone,
        dueOn: a.due_on,
        title: a.title,
        recipients: a.recipients,
      }));
      if (!opts.dryRun) run.emails = await deliverEmails(opts.db, ws.id as string, ws.slug as string, opts.baseUrl, opts.email ?? {});
    } catch (e) {
      run.ok = false;
      run.error = e instanceof Error ? e.message : String(e);
    }
    runs.push(run);
  }
  return runs;
}

type PendingRead = {
  notice_id: string;
  member_id: string;
  email_first_try_at: string | null;
  member: { name: string; email: string; archived_at: string | null } | null;
  notice: {
    kind: NoticeKind;
    due_on: string;
    resolved_at: string | null;
    project_id: string;
    title: string;
    body: string;
    contract: { ends_on: string | null; renewal: "auto" | "manual" | "none"; renewal_term_months: number | null } | null;
    project: { name: string; client: { name: string } | null } | null;
  } | null;
};

/**
 * Emails each recipient of the workspace's notices that has not been tried (from the last 14
 * days) or is pending after a quota or rate limit. Recipients are the notice_reads rows, which
 * are workspace members only, at the email on their member row. On a 429 the run stops sending:
 * that recipient is recorded as pending and the rest wait for the next daily run.
 *
 * Each send is claimed first (email_status 'sending' with its idempotency key, migration 0032),
 * then sent, then recorded. A row still 'sending' after SENDING_STALE_MINUTES was sent or not,
 * and nothing records which: it becomes 'unconfirmed' and is never resent automatically.
 */
export async function deliverEmails(
  db: SupabaseClient,
  workspaceId: string,
  slug: string,
  baseUrl: string,
  opts: NonNullable<JobOptions["email"]> = {},
): Promise<EmailTally> {
  const config = opts.config === undefined ? emailConfig() : opts.config;
  const now = opts.now ?? (() => new Date());
  const pause = opts.pauseMs ?? 600;
  const since = new Date(now().getTime() - 14 * 86_400_000).toISOString();
  const tally: EmailTally = { tried: 0, sent: 0, noProvider: 0, pending: 0, failed: 0, unconfirmed: 0, stopped: false };

  // An earlier run claimed these and never recorded a result: unknown, so do not send them again.
  const stale = new Date(now().getTime() - SENDING_STALE_MINUTES * 60_000).toISOString();
  const { data: lost, error: lostError } = await db
    .from("notice_reads")
    .update({
      email_status: "unconfirmed",
      email_error: "The send started but its result was not recorded. It was not sent again.",
    })
    .eq("workspace_id", workspaceId)
    .eq("email_status", "sending")
    .lt("email_at", stale)
    .select("notice_id");
  if (lostError) throw new Error(`Could not check unfinished sends: ${lostError.message}`);
  tally.unconfirmed = lost?.length ?? 0;

  const { data, error } = await db
    .from("notice_reads")
    .select(
      "notice_id, member_id, email_first_try_at, member:members(name, email, archived_at), notice:notices(kind, due_on, resolved_at, project_id, title, body, contract:project_contracts(ends_on, renewal, renewal_term_months), project:projects(name, client:clients(name)))",
    )
    .eq("workspace_id", workspaceId)
    .or(`and(email_status.is.null,created_at.gte.${since}),email_status.eq.pending`)
    .order("created_at")
    .limit(500)
    .returns<PendingRead[]>();
  if (error) throw new Error(`Could not read notice recipients: ${error.message}`);
  const record = async (r: PendingRead, patch: Record<string, unknown>) => {
    const { error: updateError } = await db
      .from("notice_reads")
      .update({ ...patch, email_at: now().toISOString(), email_first_try_at: r.email_first_try_at ?? now().toISOString() })
      .eq("notice_id", r.notice_id)
      .eq("member_id", r.member_id);
    if (updateError) throw new Error(`Could not record an email result: ${updateError.message}`);
  };

  for (const r of data ?? []) {
    const n = r.notice;
    if (!n) continue;
    // Resolved before it was emailed: the contract changed, so the email would be out of date.
    if (n.resolved_at) {
      await record(r, { email_status: "skipped", email_error: null });
      continue;
    }
    if (!r.member || r.member.archived_at !== null) {
      await record(r, { email_status: "skipped", email_error: null });
      continue;
    }
    const input: NoticeEmailInput = {
      kind: n.kind,
      clientName: n.project?.client?.name ?? "",
      projectName: n.project?.name ?? "",
      dueOn: n.due_on,
      endsOn: n.contract?.ends_on ?? null,
      renewal: n.contract?.renewal ?? "manual",
      renewalTermMonths: n.contract?.renewal_term_months ?? null,
      link: `${baseUrl.replace(/\/$/, "")}/w/${slug}/projects/${n.project_id}${n.kind.startsWith("project_") ? "" : "?tab=contract"}`,
      title: n.title,
      body: n.body,
    };
    if (config && tally.tried > 0 && pause > 0) await new Promise((done) => setTimeout(done, pause));
    if (config) {
      // Claim the row before sending. No row back: another run claimed it first.
      const { data: claimed, error: claimError } = await db
        .from("notice_reads")
        .update({
          email_status: "sending",
          email_idempotency_key: idempotencyKey(r.notice_id, r.member_id),
          email_at: now().toISOString(),
          email_first_try_at: r.email_first_try_at ?? now().toISOString(),
        })
        .eq("notice_id", r.notice_id)
        .eq("member_id", r.member_id)
        .or("email_status.is.null,email_status.eq.pending")
        .select("notice_id");
      if (claimError) throw new Error(`Could not record a send before it started: ${claimError.message}`);
      if (!claimed?.length) continue;
    }
    const result = await sendNoticeEmail({ memberId: r.member_id, name: r.member.name, email: r.member.email }, input, {
      noticeId: r.notice_id,
      config,
      fetch: opts.fetch,
    });
    const rec = deliveryRecord(result, r.email_first_try_at, now());
    await record(r, rec);
    tally.tried += 1;
    if (rec.email_status === "sent") tally.sent += 1;
    else if (rec.email_status === "no_provider") tally.noProvider += 1;
    else if (rec.email_status === "pending") tally.pending += 1;
    else tally.failed += 1;
    if (!result.sent && (result.reason === "quota" || result.reason === "rate_limited")) {
      tally.stopped = true;
      break;
    }
  }
  return tally;
}

/** One line per workspace, for logs and the script. */
export function summarize(runs: WorkspaceRun[]): string[] {
  return runs.map((r) => {
    if (!r.ok) return `${r.slug} ${r.today}: failed: ${r.error}`;
    const renewed = r.actions.filter((a) => a.action === "renewed").length;
    const notices = r.actions.filter((a) => a.action === "notice").length;
    const e = r.emails;
    const email = e.tried
      ? `, emails ${e.sent} sent, ${e.pending} pending, ${e.failed} failed, ${e.noProvider} without a provider${e.stopped ? " (stopped at a provider limit)" : ""}`
      : "";
    const lost = e.unconfirmed ? `, ${e.unconfirmed} unconfirmed emails not resent` : "";
    const failed = r.actions.filter((a) => a.action === "failed").length;
    return `${r.slug} ${r.today}: ${renewed} renewed, ${notices} notices${failed ? `, ${failed} contracts failed` : ""}${email}${lost}`;
  });
}
