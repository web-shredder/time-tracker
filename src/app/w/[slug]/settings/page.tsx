import type { Metadata } from "next";
import { getSession } from "@/lib/session";
import { atLeast } from "@/server/act";
import { logoUrl } from "@/server/logos/url";
import { pageAccess, readFailed } from "../_manage/access";
import { emailConfig } from "@/server/notices/email";
import { SettingsScreen } from "./SettingsScreen";
import { readModules } from "@/server/invoicing/context";

export const metadata: Metadata = { title: "Settings" };

// Reads the session, so the page renders per request.
export const instant = false;

/** The first day of each of the last 12 months, newest first, in the workspace's time zone. */
function lastMonths(timezone: string): string[] {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: timezone, year: "numeric", month: "numeric" }).formatToParts(new Date());
  let y = Number(parts.find((p) => p.type === "year")?.value);
  let m = Number(parts.find((p) => p.type === "month")?.value);
  const months: string[] = [];
  for (let i = 0; i < 12; i++) {
    months.push(`${y}-${String(m).padStart(2, "0")}-01`);
    m -= 1;
    if (m === 0) {
      m = 12;
      y -= 1;
    }
  }
  return months;
}

/** The first row of public.assistant_month_spend as cents, or null when it was not read. */
function assistantSpend(data: unknown): { spentCents: number; limitCents: number } | null {
  const row = Array.isArray(data) ? (data[0] as { spent_cents: number | string; limit_cents: number } | undefined) : undefined;
  return row ? { spentCents: Number(row.spent_cents), limitCents: Number(row.limit_cents) } : null;
}

export default async function SettingsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { m, db } = await pageAccess(slug, "manager");
  const session = await getSession();

  const canEdit = atLeast(m.role, "admin");
  const [ws, domains, locks, spend, unconfirmed, teams] = await Promise.all([
    db
      .from("workspaces")
      .select(
        "name, timezone, week_starts_on, notes_required, billable_target_pct, logo_path, logo_source, notice_deadline_days, notice_end_days, notice_on_expiry, notice_on_renewal, notice_managers, notice_budget_email, notice_team_id, reminder_enabled, reminder_weekday, reminder_hour, reminder_threshold_percent",
      )
      .eq("id", m.workspaceId)
      .single(),
    db.from("workspace_domains").select("domain").eq("workspace_id", m.workspaceId).order("created_at").order("domain"),
    db
      .from("month_locks")
      .select("month, locked_at, locker:members!month_locks_locked_by_fkey(name)")
      .eq("workspace_id", m.workspaceId),
    canEdit ? db.rpc("assistant_month_spend", { p_ws: m.workspaceId }) : Promise.resolve({ data: null, error: null }),
    canEdit ? db.rpc("notice_email_unconfirmed", { p_ws: m.workspaceId }) : Promise.resolve({ data: null, error: null }),
    db.from("teams").select("id, name").eq("workspace_id", m.workspaceId).is("archived_at", null).order("name"),
  ]);
  // "Standard hourly rate for estimates" (migration 0049): owner and admin.
  const rateSettings = canEdit ? await db.from("workspace_rate_settings").select("estimate_rate_cents").eq("workspace_id", m.workspaceId).maybeSingle() : null;
  const standardRateCents = rateSettings?.data?.estimate_rate_cents == null ? null : Number(rateSettings.data.estimate_rate_cents);
  if (ws.error) readFailed("the workspace", ws.error.message);
  if (domains.error) readFailed("domains", domains.error.message);
  if (locks.error) readFailed("closed months", locks.error.message);

  // Company holidays (migration 0033). Before it is applied the table is missing and the
  // section lists none.
  const holidays = await db.from("workspace_holidays").select("holiday_on, name").eq("workspace_id", m.workspaceId).order("holiday_on");
  if (holidays.error) console.error("Could not read holidays", holidays.error.message);

  const lockByMonth = new Map(
    (locks.data ?? []).map((l) => [
      l.month as string,
      { lockedAt: l.locked_at as string, by: ((l.locker as { name?: string } | null)?.name ?? "") as string },
    ]),
  );
  const timezone = ws.data.timezone as string;
  const months = lastMonths(timezone).map((month) => ({ month, lock: lockByMonth.get(month) ?? null }));
  const email = session?.email ?? "";

  // A scheduled deletion (migration 0040) and the name of the owner who asked.
  // Read on its own, so the page still opens where migration 0040 is not applied yet.
  const { data: del } = await db.from("workspaces").select("deletion_due_at, deletion_requested_by").eq("id", m.workspaceId).maybeSingle();
  const dueAt = (del?.deletion_due_at as string | null | undefined) ?? null;
  let requestedBy = "an owner";
  if (dueAt && del?.deletion_requested_by) {
    const { data: by } = await db.from("members").select("name").eq("id", del.deletion_requested_by as string).maybeSingle();
    if (by?.name) requestedBy = by.name as string;
  }
  const myDomain = email.includes("@") ? email.split("@").pop()!.toLowerCase() : "";

  const modules = await readModules(db, m.workspaceId);

  return (
    <SettingsScreen
      slug={slug}
      modules={modules}
      standardRateCents={standardRateCents}
      canEdit={canEdit}
      assistant={assistantSpend(spend.data)}
      canImport={m.role === "owner"}
      isOwner={m.role === "owner"}
      pendingDeletion={dueAt ? { dueAt, requestedBy } : null}
      logo={{
        slug,
        name: ws.data.name as string,
        url: logoUrl(ws.data.logo_path as string | null),
        source: (ws.data.logo_source as "fetched" | "uploaded" | null) ?? null,
      }}
      workspace={{
        name: ws.data.name as string,
        timezone,
        weekStartsOn: ws.data.week_starts_on as number,
        notesRequired: ws.data.notes_required as boolean,
        billableTargetPct: ws.data.billable_target_pct as number,
      }}
      timezones={[...Intl.supportedValuesOf("timeZone"), "UTC"]}
      domains={(domains.data ?? []).map((d) => d.domain as string)}
      myDomain={myDomain}
      months={months}
      notices={{
        deadlineDays: ws.data.notice_deadline_days as number[],
        endDays: ws.data.notice_end_days as number[],
        onExpiry: ws.data.notice_on_expiry as boolean,
        onRenewal: ws.data.notice_on_renewal as boolean,
        managers: ws.data.notice_managers as boolean,
        budgetEmail: ws.data.notice_budget_email === true,
      }}
      noticeTeamId={(ws.data.notice_team_id as string | null) ?? null}
      teams={(teams.data ?? []).map((t) => ({ id: t.id as string, name: t.name as string }))}
      emailFrom={emailConfig()?.from ?? null}
      holidays={(holidays.data ?? []).map((h) => ({ date: h.holiday_on as string, name: h.name as string }))}
      thisYear={Number(months[0].month.slice(0, 4))}
      reminders={{
        enabled: ws.data.reminder_enabled === true,
        weekday: Number(ws.data.reminder_weekday ?? 5),
        hour: Number(ws.data.reminder_hour ?? 15),
        thresholdPercent: Number(ws.data.reminder_threshold_percent ?? 10),
      }}
      unconfirmedEmails={typeof unconfirmed.data === "number" ? unconfirmed.data : 0}
    />
  );
}
