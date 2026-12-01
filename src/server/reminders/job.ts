// The timesheet reminder job. /api/cron/reminders calls it every hour (vercel.json). For each
// workspace with reminders on, it reads the local weekday and hour in the workspace's time zone;
// on the chosen day from the chosen hour, it emails each person who tracks time, has signed in,
// has not turned their reminder off, and logged less than their capacity for the week (holidays
// and time off left out) by more than the threshold (src/domain/reminders.ts).
//
// Idempotent per person and week: reminder_sends (migration 0044) is unique on (member_id,
// week_start), and each send is claimed as 'sending' before the provider call with the idempotency
// key reminder-<member>-<week>. As the notices do: a pause between sends, and on a 429 (rate limit
// or quota) the run stops, the person is recorded 'pending' and the next hourly run that day tries
// again; when the day has passed, 'pending' rows become 'failed'. A row left in 'sending' for 10
// minutes becomes 'unconfirmed' and is not resent. Links use only the trusted origin.
//
// No "server-only" import: the tests run it with an in-memory store, an injected fetch and a clock.

import type { SupabaseClient } from "@supabase/supabase-js";
import { reminderDue, weekShortfall, type WeekEntry } from "@/domain/reminders";
import { addDays } from "@/domain/zoned";
import { emailConfig, sendEmail, type EmailConfig } from "@/server/email/send";
import { reminderEmail, weekLink } from "./email";

export type ReminderWorkspace = {
  id: string;
  slug: string;
  name: string;
  timezone: string;
  weekStartsOn: 0 | 1;
  weekday: number;
  hour: number;
  thresholdPercent: number;
};

export type ReminderPerson = { memberId: string; email: string; weeklyMinutes: number };

export type ReminderSendRow = { memberId: string; status: string; updatedAt: string };

export type ReminderStore = {
  /** Workspaces with reminders on. */
  workspaces(): Promise<ReminderWorkspace[]>;
  /** Active people who track time, have signed in and have not turned their reminder off. */
  people(workspaceId: string): Promise<ReminderPerson[]>;
  week(workspaceId: string, from: string, to: string): Promise<{ entries: (WeekEntry & { memberId: string })[]; holidays: string[] }>;
  sends(workspaceId: string, weekStart: string): Promise<ReminderSendRow[]>;
  /** Claims a send ('sending'): a new row, or a 'pending' row again. False when another run has it. */
  claim(row: { workspaceId: string; memberId: string; weekStart: string; key: string; logged: number; capacity: number; at: string }): Promise<boolean>;
  record(memberId: string, weekStart: string, patch: { status: string; messageId: string | null; error: string | null; at: string }): Promise<void>;
  /** 'sending' rows not updated since `before` become 'unconfirmed'. */
  markUnconfirmed(workspaceId: string, before: string): Promise<number>;
  /** 'pending' rows of weeks other than `weekStart`, or of this week when the day has passed, become 'failed'. */
  giveUpPending(workspaceId: string, currentWeekStart: string, dayOver: boolean): Promise<number>;
};

export type ReminderTally = { slug: string; due: boolean; weekStart: string; checked: number; sent: number; pending: number; failed: number; noProvider: number; stopped: boolean; error?: string };

export const SENDING_STALE_MINUTES = 10;

export async function runReminderJob(opts: {
  store: ReminderStore;
  /** The trusted origin for links (src/server/email/origin.ts). */
  origin: string;
  now?: () => Date;
  email?: { config?: EmailConfig | null; fetch?: typeof fetch; pauseMs?: number };
}): Promise<ReminderTally[]> {
  const now = opts.now ?? (() => new Date());
  const config = opts.email?.config === undefined ? emailConfig() : opts.email.config;
  const pause = opts.email?.pauseMs ?? 600;
  const out: ReminderTally[] = [];
  let stopped = false;

  for (const ws of await opts.store.workspaces()) {
    const due = reminderDue(now(), { timezone: ws.timezone, weekStartsOn: ws.weekStartsOn, weekday: ws.weekday, hour: ws.hour });
    const tally: ReminderTally = { slug: ws.slug, due: due.due, weekStart: due.weekStart, checked: 0, sent: 0, pending: 0, failed: 0, noProvider: 0, stopped: false };
    out.push(tally);
    try {
      await opts.store.markUnconfirmed(ws.id, new Date(now().getTime() - SENDING_STALE_MINUTES * 60_000).toISOString());
      await opts.store.giveUpPending(ws.id, due.weekStart, !due.due);
      if (!due.due || stopped) {
        tally.stopped = stopped;
        continue;
      }
      const weekEnd = addDays(due.weekStart, 6);
      const [people, week, sends] = await Promise.all([
        opts.store.people(ws.id),
        opts.store.week(ws.id, due.weekStart, weekEnd),
        opts.store.sends(ws.id, due.weekStart),
      ]);
      const done = new Map(sends.map((s) => [s.memberId, s.status]));
      for (const p of people) {
        const prior = done.get(p.memberId);
        if (prior && prior !== "pending") continue;
        tally.checked += 1;
        const short = weekShortfall({
          weekStart: due.weekStart,
          today: due.today,
          weeklyMinutes: p.weeklyMinutes,
          holidays: week.holidays,
          entries: week.entries.filter((e) => e.memberId === p.memberId),
          thresholdPercent: ws.thresholdPercent,
        });
        if (!short.remind) continue;
        const at = now().toISOString();
        if (!config) {
          if (await opts.store.claim({ workspaceId: ws.id, memberId: p.memberId, weekStart: due.weekStart, key: `reminder-${p.memberId}-${due.weekStart}`, logged: short.loggedMinutes, capacity: short.capacityMinutes, at })) {
            await opts.store.record(p.memberId, due.weekStart, { status: "no_provider", messageId: null, error: null, at });
            tally.noProvider += 1;
          }
          continue;
        }
        if (tally.sent + tally.failed > 0 && pause > 0) await new Promise((r) => setTimeout(r, pause));
        const key = `reminder-${p.memberId}-${due.weekStart}`;
        if (!(await opts.store.claim({ workspaceId: ws.id, memberId: p.memberId, weekStart: due.weekStart, key, logged: short.loggedMinutes, capacity: short.capacityMinutes, at }))) continue;
        const mail = reminderEmail({
          workspaceName: ws.name,
          weekStart: due.weekStart,
          loggedMinutes: short.loggedMinutes,
          capacityMinutes: short.capacityMinutes,
          missingDays: short.missingDays,
          link: weekLink(opts.origin, ws.slug, due.weekStart),
        });
        const result = await sendEmail({ to: p.email, ...mail, idempotencyKey: key }, { config, fetch: opts.email?.fetch });
        const finished = now().toISOString();
        if (result.sent) {
          await opts.store.record(p.memberId, due.weekStart, { status: "sent", messageId: result.messageId, error: null, at: finished });
          tally.sent += 1;
        } else if (result.retry) {
          await opts.store.record(p.memberId, due.weekStart, { status: "pending", messageId: null, error: (result.detail ?? result.reason).slice(0, 500), at: finished });
          tally.pending += 1;
          if (result.reason === "quota" || result.reason === "rate_limited") {
            stopped = true;
            tally.stopped = true;
            break;
          }
        } else {
          await opts.store.record(p.memberId, due.weekStart, { status: "failed", messageId: null, error: (result.detail ?? result.reason).slice(0, 500), at: finished });
          tally.failed += 1;
        }
      }
    } catch (e) {
      tally.error = e instanceof Error ? e.message : String(e);
    }
  }
  return out;
}

/** One line per workspace, for logs. */
export function summarizeReminders(runs: ReminderTally[]): string[] {
  return runs.map((r) =>
    r.error
      ? `${r.slug}: failed: ${r.error}`
      : r.due
        ? `${r.slug}: week of ${r.weekStart}: ${r.checked} checked, ${r.sent} sent, ${r.pending} pending, ${r.failed} failed, ${r.noProvider} without email${r.stopped ? ", stopped at a rate limit" : ""}`
        : `${r.slug}: not due`,
  );
}

/** The store on the service-role client. The cron route uses it after checking CRON_SECRET. */
export function supabaseReminderStore(db: SupabaseClient): ReminderStore {
  const must = <T>(r: { data: T | null; error: { message: string } | null }, what: string): T => {
    if (r.error) throw new Error(`${what}: ${r.error.message}`);
    return r.data as T;
  };
  return {
    async workspaces() {
      const rows = must(
        await db
          .from("workspaces")
          .select("id, slug, name, timezone, week_starts_on, reminder_weekday, reminder_hour, reminder_threshold_percent")
          .eq("reminder_enabled", true)
          .is("deletion_due_at", null)
          .order("slug"),
        "workspaces",
      ) as Record<string, unknown>[];
      return rows.map((w) => ({
        id: String(w.id),
        slug: String(w.slug),
        name: String(w.name),
        timezone: String(w.timezone),
        weekStartsOn: Number(w.week_starts_on) === 0 ? 0 : 1,
        weekday: Number(w.reminder_weekday),
        hour: Number(w.reminder_hour),
        thresholdPercent: Number(w.reminder_threshold_percent),
      }));
    },
    async people(workspaceId) {
      const rows = must(
        await db
          .from("members")
          .select("id, email, weekly_capacity_minutes, prefs:member_prefs(reminder_off)")
          .eq("workspace_id", workspaceId)
          .eq("tracks_time", true)
          .is("archived_at", null)
          .is("removed_at", null)
          .not("user_id", "is", null),
        "members",
      ) as { id: string; email: string; weekly_capacity_minutes: number; prefs: { reminder_off: boolean } | { reminder_off: boolean }[] | null }[];
      return rows
        .filter((m) => {
          const pref = Array.isArray(m.prefs) ? m.prefs[0] : m.prefs;
          return pref?.reminder_off !== true;
        })
        .map((m) => ({ memberId: m.id, email: String(m.email), weeklyMinutes: Number(m.weekly_capacity_minutes) }));
    },
    async week(workspaceId, from, to) {
      const [entries, holidays] = await Promise.all([
        db
          .from("time_entries")
          .select("member_id, entry_date, minutes, project:projects!inner(type)")
          .eq("workspace_id", workspaceId)
          .gte("entry_date", from)
          .lte("entry_date", to)
          .limit(20_000),
        db.from("workspace_holidays").select("holiday_on").eq("workspace_id", workspaceId).gte("holiday_on", from).lte("holiday_on", to),
      ]);
      type E = { member_id: string; entry_date: string; minutes: number; project: { type: string } | { type: string }[] };
      return {
        entries: (must(entries, "time_entries") as E[]).map((e) => {
          const project = Array.isArray(e.project) ? e.project[0] : e.project;
          return { memberId: e.member_id, date: String(e.entry_date).slice(0, 10), minutes: Number(e.minutes), timeOff: project?.type === "time_off" };
        }),
        holidays: (must(holidays, "workspace_holidays") as { holiday_on: string }[]).map((h) => String(h.holiday_on).slice(0, 10)),
      };
    },
    async sends(workspaceId, weekStart) {
      const rows = must(await db.from("reminder_sends").select("member_id, status, updated_at").eq("workspace_id", workspaceId).eq("week_start", weekStart), "reminder_sends") as {
        member_id: string;
        status: string;
        updated_at: string;
      }[];
      return rows.map((r) => ({ memberId: r.member_id, status: r.status, updatedAt: r.updated_at }));
    },
    async claim(row) {
      const inserted = await db
        .from("reminder_sends")
        .insert({
          workspace_id: row.workspaceId,
          member_id: row.memberId,
          week_start: row.weekStart,
          status: "sending",
          idempotency_key: row.key,
          logged_minutes: row.logged,
          capacity_minutes: row.capacity,
          first_try_at: row.at,
          updated_at: row.at,
        })
        .select("id");
      if (!inserted.error) return (inserted.data?.length ?? 0) > 0;
      if (inserted.error.code !== "23505") throw new Error(`reminder_sends: ${inserted.error.message}`);
      // The row exists: claim it again only when it is waiting for a retry.
      const again = await db
        .from("reminder_sends")
        .update({ status: "sending", logged_minutes: row.logged, capacity_minutes: row.capacity, updated_at: row.at })
        .eq("member_id", row.memberId)
        .eq("week_start", row.weekStart)
        .eq("status", "pending")
        .select("id");
      return (must(again, "reminder_sends") as unknown[]).length > 0;
    },
    async record(memberId, weekStart, patch) {
      const r = await db
        .from("reminder_sends")
        .update({ status: patch.status, message_id: patch.messageId, error: patch.error, updated_at: patch.at })
        .eq("member_id", memberId)
        .eq("week_start", weekStart);
      if (r.error) throw new Error(`reminder_sends: ${r.error.message}`);
    },
    async markUnconfirmed(workspaceId, before) {
      const r = await db
        .from("reminder_sends")
        .update({ status: "unconfirmed", error: "The send started but its result was not recorded. It was not sent again." })
        .eq("workspace_id", workspaceId)
        .eq("status", "sending")
        .lt("updated_at", before)
        .select("id");
      return (must(r, "reminder_sends") as unknown[]).length;
    },
    async giveUpPending(workspaceId, currentWeekStart, dayOver) {
      let q = db
        .from("reminder_sends")
        .update({ status: "failed", error: "The reminder day ended before the email service accepted the email." })
        .eq("workspace_id", workspaceId)
        .eq("status", "pending");
      if (!dayOver) q = q.neq("week_start", currentWeekStart);
      const r = await q.select("id");
      return (must(r, "reminder_sends") as unknown[]).length;
    },
  };
}
