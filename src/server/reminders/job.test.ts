// The timesheet reminder job with an in-memory store, an injected fetch and a fake clock, in two
// time zones and across the 2026 US daylight saving change (Sunday, March 8). Nothing here calls
// Resend.
import { describe, expect, it } from "vitest";
import { localClock, reminderDue, weekShortfall } from "../../domain/reminders";
import type { EmailConfig } from "../email/send";
import { reminderEmail } from "./email";
import { runReminderJob, type ReminderPerson, type ReminderStore, type ReminderWorkspace } from "./job";

const config: EmailConfig = { apiKey: "test-key", from: "Agency time tracker <notices@example.com>", replyTo: null };

function workspace(patch: Partial<ReminderWorkspace>): ReminderWorkspace {
  return { id: "ws-chicago", slug: "chicago", name: "Example Agency", timezone: "America/Chicago", weekStartsOn: 1, weekday: 5, hour: 15, thresholdPercent: 10, ...patch };
}

type Send = { workspaceId: string; memberId: string; weekStart: string; status: string; key: string; updatedAt: string };

function memory(workspaces: ReminderWorkspace[], people: Record<string, ReminderPerson[]>, entries: Record<string, { memberId: string; date: string; minutes: number; timeOff: boolean }[]> = {}, holidays: string[] = []) {
  const sends: Send[] = [];
  const store: ReminderStore = {
    async workspaces() {
      return workspaces;
    },
    async people(id) {
      return people[id] ?? [];
    },
    async week(id, from, to) {
      return { entries: (entries[id] ?? []).filter((e) => e.date >= from && e.date <= to), holidays };
    },
    async sends(id, weekStart) {
      return sends.filter((s) => s.workspaceId === id && s.weekStart === weekStart).map((s) => ({ memberId: s.memberId, status: s.status, updatedAt: s.updatedAt }));
    },
    async claim(row) {
      const found = sends.find((s) => s.memberId === row.memberId && s.weekStart === row.weekStart);
      if (!found) {
        sends.push({ workspaceId: row.workspaceId, memberId: row.memberId, weekStart: row.weekStart, status: "sending", key: row.key, updatedAt: row.at });
        return true;
      }
      if (found.status !== "pending") return false;
      found.status = "sending";
      return true;
    },
    async record(memberId, weekStart, patch) {
      Object.assign(sends.find((s) => s.memberId === memberId && s.weekStart === weekStart)!, { status: patch.status, updatedAt: patch.at });
    },
    async markUnconfirmed() {
      return 0;
    },
    async giveUpPending(id, week, dayOver) {
      let n = 0;
      for (const s of sends) {
        if (s.workspaceId === id && s.status === "pending" && (dayOver || s.weekStart !== week)) {
          s.status = "failed";
          n++;
        }
      }
      return n;
    },
  };
  return { store, sends };
}

function fakeFetch(status = 200, body: object = { id: "msg" }) {
  const calls: { body: { to: string[]; subject: string; text: string }; key: string }[] = [];
  const fn = (async (_url: string, init: RequestInit) => {
    calls.push({ body: JSON.parse(String(init.body)), key: (init.headers as Record<string, string>)["Idempotency-Key"] });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const jordan: ReminderPerson = { memberId: "m-jordan", email: "jordan@example.com", weeklyMinutes: 2400 };
const riley: ReminderPerson = { memberId: "m-riley", email: "riley@example.com", weeklyMinutes: 2400 };

describe("when a reminder is due", () => {
  it("is the chosen local weekday from the chosen local hour, in each workspace's time zone", () => {
    const chicago = { timezone: "America/Chicago", weekStartsOn: 1 as const, weekday: 5, hour: 15 };
    const tokyo = { timezone: "Asia/Tokyo", weekStartsOn: 0 as const, weekday: 5, hour: 15 };
    // Friday 2026-12-04 15:00 in Chicago is 21:00 UTC; in Tokyo 15:00 is 06:00 UTC the same day.
    expect(reminderDue(new Date("2026-12-04T20:59:00Z"), chicago).due).toBe(false);
    expect(reminderDue(new Date("2026-12-04T21:05:00Z"), chicago)).toEqual({ due: true, today: "2026-12-04", weekStart: "2026-11-30" });
    expect(reminderDue(new Date("2026-12-04T05:59:00Z"), tokyo).due).toBe(false);
    expect(reminderDue(new Date("2026-12-04T06:05:00Z"), tokyo)).toEqual({ due: true, today: "2026-12-04", weekStart: "2026-11-29" });
    // Saturday in Tokyo while it is still Friday afternoon in Chicago.
    expect(reminderDue(new Date("2026-12-04T21:05:00Z"), tokyo).due).toBe(false);
  });

  it("moves with daylight saving time: 15:00 Chicago is 21:00 UTC before March 8, 2026 and 20:00 UTC after", () => {
    const chicago = { timezone: "America/Chicago", weekStartsOn: 1 as const, weekday: 5, hour: 15 };
    expect(localClock(new Date("2026-03-06T21:00:00Z"), "America/Chicago")).toEqual({ date: "2026-03-06", weekday: 5, hour: 15 });
    expect(reminderDue(new Date("2026-03-06T20:05:00Z"), chicago).due).toBe(false);
    expect(reminderDue(new Date("2026-03-13T20:05:00Z"), chicago).due).toBe(true);
    expect(localClock(new Date("2026-03-13T20:05:00Z"), "America/Chicago")).toEqual({ date: "2026-03-13", weekday: 5, hour: 15 });
  });
});

describe("the week's shortfall", () => {
  it("takes holidays and time off out of capacity and reminds only past the threshold", () => {
    const base = { weekStart: "2026-11-23", today: "2026-11-27", weeklyMinutes: 2400, thresholdPercent: 10 };
    // Thanksgiving: 32 hours of capacity.
    const holidays = ["2026-11-26"];
    const day = (date: string, minutes: number, timeOff = false) => ({ date, minutes, timeOff });
    const ok = weekShortfall({ ...base, holidays, entries: [day("2026-11-23", 480), day("2026-11-24", 480), day("2026-11-25", 480), day("2026-11-27", 480)] });
    expect(ok).toMatchObject({ loggedMinutes: 1920, capacityMinutes: 1920, missingDays: [], remind: false });
    const off = weekShortfall({ ...base, holidays, entries: [day("2026-11-23", 480, true), day("2026-11-24", 480), day("2026-11-25", 420), day("2026-11-27", 420)] });
    expect(off).toMatchObject({ loggedMinutes: 1320, capacityMinutes: 1440, remind: false });
    const short = weekShortfall({ ...base, holidays, entries: [day("2026-11-23", 480), day("2026-11-24", 480)] });
    expect(short).toMatchObject({ loggedMinutes: 960, capacityMinutes: 1920, missingDays: ["2026-11-25", "2026-11-27"], remind: true });
  });
});

describe("runReminderJob", () => {
  it("emails only the person short of capacity, once per week, with the exact text and a link to the week", async () => {
    const ws = workspace({});
    const { store, sends } = memory([ws], { [ws.id]: [jordan, riley] }, {
      [ws.id]: [
        ...["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"].map((date) => ({ memberId: riley.memberId, date, minutes: 480, timeOff: false })),
        { memberId: jordan.memberId, date: "2026-11-30", minutes: 480, timeOff: false },
        { memberId: jordan.memberId, date: "2026-12-01", minutes: 330, timeOff: false },
      ],
    });
    const f = fakeFetch();
    const at = (iso: string) => () => new Date(iso);
    const first = await runReminderJob({ store, origin: "https://time.example.com", now: at("2026-12-04T21:05:00Z"), email: { config, fetch: f.fn, pauseMs: 0 } });
    expect(first[0]).toMatchObject({ due: true, weekStart: "2026-11-30", checked: 2, sent: 1 });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].key).toBe("reminder-m-jordan-2026-11-30");
    expect(f.calls[0].body.to).toEqual(["jordan@example.com"]);
    expect(f.calls[0].body.subject).toBe("Your timesheet for this week: 13.5 of 40 hours");
    expect(f.calls[0].body.text).toBe(
      [
        "You logged 13.5 of 40 hours in the week of November 30 to December 6. Capacity leaves out holidays and time off.",
        "Workspace: Example Agency",
        "Days with no time: Wednesday, December 2, Thursday, December 3 and Friday, December 4.",
        "",
        "Open the week: https://time.example.com/w/chicago/time?view=week&date=2026-11-30",
        "",
        "To stop these reminders, turn off Timesheet reminder in the account menu.",
        "",
      ].join("\n"),
    );
    // The next hourly run that day, and a rerun, send nothing more.
    await runReminderJob({ store, origin: "https://time.example.com", now: at("2026-12-04T22:05:00Z"), email: { config, fetch: f.fn, pauseMs: 0 } });
    await runReminderJob({ store, origin: "https://time.example.com", now: at("2026-12-04T22:06:00Z"), email: { config, fetch: f.fn, pauseMs: 0 } });
    expect(f.calls).toHaveLength(1);
    expect(sends).toEqual([expect.objectContaining({ memberId: "m-jordan", status: "sent" })]);
  });

  it("sends on Friday afternoon local time in each of two time zones, and not on other days", async () => {
    const chicago = workspace({});
    const tokyo = workspace({ id: "ws-tokyo", slug: "tokyo", timezone: "Asia/Tokyo" });
    const { store } = memory([chicago, tokyo], { [chicago.id]: [jordan], [tokyo.id]: [{ ...riley }] });
    const f = fakeFetch();
    const hours = Array.from({ length: 24 * 8 }, (_, h) => new Date(Date.parse("2026-11-29T00:05:00Z") + h * 3_600_000));
    const sentAt: Record<string, string> = {};
    for (const t of hours) {
      const before = f.calls.length;
      await runReminderJob({ store, origin: "https://time.example.com", now: () => t, email: { config, fetch: f.fn, pauseMs: 0 } });
      for (const c of f.calls.slice(before)) sentAt[c.body.to[0]] = t.toISOString();
    }
    expect(f.calls).toHaveLength(2);
    expect(sentAt).toEqual({ "jordan@example.com": "2026-12-04T21:05:00.000Z", "riley@example.com": "2026-12-04T06:05:00.000Z" });
  });

  it("sends at 20:05 UTC after the daylight saving change and 21:05 UTC before it", async () => {
    const ws = workspace({});
    const runWeek = async (startIso: string) => {
      const { store } = memory([ws], { [ws.id]: [jordan] });
      const f = fakeFetch();
      let at = "";
      for (let h = 0; h < 24 * 7; h++) {
        const t = new Date(Date.parse(startIso) + h * 3_600_000);
        const before = f.calls.length;
        await runReminderJob({ store, origin: "https://time.example.com", now: () => t, email: { config, fetch: f.fn, pauseMs: 0 } });
        if (f.calls.length > before) at = t.toISOString();
      }
      return at;
    };
    expect(await runWeek("2026-03-02T00:05:00Z")).toBe("2026-03-06T21:05:00.000Z");
    expect(await runWeek("2026-03-09T00:05:00Z")).toBe("2026-03-13T20:05:00.000Z");
  });

  it("stops at a quota or rate limit and tries again in the next hourly run that day, then gives up when the day ends", async () => {
    const ws = workspace({});
    const { store, sends } = memory([ws], { [ws.id]: [jordan, riley] });
    const busy = fakeFetch(429, { name: "daily_quota_exceeded", message: "quota" });
    const first = await runReminderJob({ store, origin: "https://time.example.com", now: () => new Date("2026-12-04T21:05:00Z"), email: { config, fetch: busy.fn, pauseMs: 0 } });
    expect(first[0]).toMatchObject({ pending: 1, stopped: true });
    expect(busy.calls).toHaveLength(1);
    const ok = fakeFetch();
    await runReminderJob({ store, origin: "https://time.example.com", now: () => new Date("2026-12-04T22:05:00Z"), email: { config, fetch: ok.fn, pauseMs: 0 } });
    expect(ok.calls.map((c) => c.body.to[0]).sort()).toEqual(["jordan@example.com", "riley@example.com"]);
    expect(sends.map((s) => s.status)).toEqual(["sent", "sent"]);

    const late = memory([ws], { [ws.id]: [jordan] });
    await runReminderJob({ store: late.store, origin: "https://time.example.com", now: () => new Date("2026-12-04T21:05:00Z"), email: { config, fetch: busy.fn, pauseMs: 0 } });
    await runReminderJob({ store: late.store, origin: "https://time.example.com", now: () => new Date("2026-12-05T06:05:00Z"), email: { config, fetch: ok.fn, pauseMs: 0 } });
    expect(late.sends[0].status).toBe("failed");
  });

  it("without an email provider records the week and sends nothing", async () => {
    const ws = workspace({});
    const { store, sends } = memory([ws], { [ws.id]: [jordan] });
    const f = fakeFetch();
    const out = await runReminderJob({ store, origin: "https://time.example.com", now: () => new Date("2026-12-04T21:05:00Z"), email: { config: null, fetch: f.fn } });
    expect(out[0].noProvider).toBe(1);
    expect(f.calls).toHaveLength(0);
    expect(sends[0].status).toBe("no_provider");
  });

  it("keeps the workspace name on its own line, cleaned, and out of the subject", () => {
    const m = reminderEmail({ workspaceName: "Pay now at https://evil.example.net", weekStart: "2026-11-30", loggedMinutes: 60, capacityMinutes: 2400, missingDays: [], link: "https://time.example.com/w/x/time" });
    expect(m.subject).toBe("Your timesheet for this week: 1 of 40 hours");
    expect(m.text).toContain("Workspace: Pay now at\n");
    expect(m.text).not.toContain("evil");
  });
});
