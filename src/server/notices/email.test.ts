import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  deliveryRecord,
  emailConfig,
  idempotencyKey,
  noticeEmail,
  noticeHtml,
  RESEND_URL,
  sendNoticeEmail,
  type EmailConfig,
  type NoticeEmailInput,
} from "./email";
import { deliverEmails } from "./job";

const base: NoticeEmailInput = {
  kind: "contract_notice_deadline",
  clientName: "Example Client A",
  projectName: "Search retainer",
  dueOn: "2027-03-02",
  endsOn: "2027-04-01",
  renewal: "auto",
  renewalTermMonths: 12,
  link: "https://example.com/w/e2e/projects/p1?tab=contract",
};

describe("noticeEmail", () => {
  it("names the client, project, dates, decision and link for each kind", () => {
    for (const kind of ["contract_notice_deadline", "contract_ending", "contract_expired", "contract_auto_renewed"] as const) {
      for (const renewal of ["auto", "manual", "none"] as const) {
        const { subject, text } = noticeEmail({ ...base, kind, renewal });
        expect(subject).toContain("Example Client A, Search retainer");
        expect(text).toContain("Example Client A, Search retainer");
        expect(text).toContain(base.link);
        expect(`${subject}${text}`).not.toMatch(/—|\bship|\bsite\b|always|never/i);
      }
    }
  });

  it("writes a project budget notice from its title and body, linking to the project page", () => {
    const link = "https://example.com/w/e2e/projects/p2";
    const { subject, text } = noticeEmail({
      ...base,
      kind: "project_over_budget",
      link,
      title: "Over budget: Example Client C, Content program",
      body: "28 of 24 hours used, 4 over the hours budget.",
    });
    expect(subject).toBe("Over budget: Example Client C, Content program");
    expect(text).toBe(
      "28 of 24 hours used, 4 over the hours budget.\nDecide: raise the hours budget with a change of scope, or plan the remaining work within it.\n\nOpen the project: https://example.com/w/e2e/projects/p2\n",
    );
    expect(noticeHtml({ ...base, kind: "project_end_date", link, title: "Ends on", body: "x" })).toContain(">Open the project</a>");
  });

  it("writes the notice deadline subject", () => {
    const { subject, text } = noticeEmail(base);
    expect(subject).toBe("Notice due by March 2, 2027: Example Client A, Search retainer");
    expect(text).toContain("ends on April 1, 2027 and renews automatically for 12 months unless notice is given by March 2, 2027.");
  });
});

const config: EmailConfig = { apiKey: "test-key-not-real", from: "Agency time tracker <notices@example.com>", replyTo: "owner@example.com" };
const casey = { memberId: "m1", name: "Casey", email: "casey@example.com" };

type Call = { url: string; init: RequestInit };

function fakeFetch(responses: { status: number; body: unknown }[]) {
  const calls: Call[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = responses[Math.min(calls.length - 1, responses.length - 1)];
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

describe("emailConfig", () => {
  it("is null without RESEND_API_KEY or a sender, and has no default addresses", () => {
    expect(emailConfig({})).toBeNull();
    expect(emailConfig({ RESEND_API_KEY: "k" })).toBeNull();
    expect(emailConfig({ BRAND_EMAIL_FROM: config.from })).toBeNull();
    expect(emailConfig({ RESEND_API_KEY: "k", BRAND_EMAIL_FROM: config.from })).toEqual({ apiKey: "k", from: config.from, replyTo: null });
    expect(emailConfig({ RESEND_API_KEY: "k", BRAND_EMAIL_FROM: config.from, BRAND_REPLY_TO: config.replyTo! })).toEqual({
      apiKey: "k",
      from: config.from,
      replyTo: config.replyTo,
    });
    expect(emailConfig({ RESEND_API_KEY: "k", NOTICE_FROM: "A <a@example.com>", NOTICE_REPLY_TO: "b@example.com" })).toEqual({
      apiKey: "k",
      from: "A <a@example.com>",
      replyTo: "b@example.com",
    });
  });
});

describe("sendNoticeEmail", () => {
  it("sends nothing without a provider or an address", async () => {
    const { fn, calls } = fakeFetch([{ status: 200, body: { id: "x" } }]);
    expect(await sendNoticeEmail(casey, base, { noticeId: "n1", config: null, fetch: fn })).toEqual({ sent: false, reason: "no_provider", retry: false });
    expect(await sendNoticeEmail({ ...casey, email: "" }, base, { noticeId: "n1", config, fetch: fn })).toMatchObject({ reason: "no_address" });
    expect(calls).toHaveLength(0);
  });

  it("posts the notice to Resend with an idempotency key per notice and recipient", async () => {
    const { fn, calls } = fakeFetch([{ status: 200, body: { id: "re_123" } }]);
    expect(await sendNoticeEmail(casey, base, { noticeId: "n1", config, fetch: fn })).toEqual({ sent: true, messageId: "re_123" });
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0];
    expect(url).toBe(RESEND_URL);
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers["Idempotency-Key"]).toBe(idempotencyKey("n1", "m1"));
    expect(headers["Idempotency-Key"]).toBe("notice-n1-m1");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers.Authorization.startsWith("Bearer ")).toBe(true);
    expect(headers.Authorization === `Bearer ${config.apiKey}`).toBe(true);
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({
      from: config.from,
      to: ["casey@example.com"],
      reply_to: "owner@example.com",
      subject: "Notice due by March 2, 2027: Example Client A, Search retainer",
    });
    expect(body.text).toContain(base.link);
    expect(body.html).toContain(`href="${base.link}"`);
    expect(body.html).not.toMatch(/<img/i);
  });

  it("returns retry on a 429, and tells a quota from a rate limit", async () => {
    const quota = fakeFetch([{ status: 429, body: { name: "daily_quota_exceeded", message: "You have exceeded your daily email sending quota." } }]);
    expect(await sendNoticeEmail(casey, base, { noticeId: "n1", config, fetch: quota.fn })).toMatchObject({ sent: false, reason: "quota", retry: true });
    const rate = fakeFetch([{ status: 429, body: { name: "rate_limit_exceeded", message: "Too many requests." } }]);
    expect(await sendNoticeEmail(casey, base, { noticeId: "n1", config, fetch: rate.fn })).toMatchObject({ reason: "rate_limited", retry: true });
    const bad = fakeFetch([{ status: 422, body: { name: "validation_error", message: "Invalid to." } }]);
    expect(await sendNoticeEmail(casey, base, { noticeId: "n1", config, fetch: bad.fn })).toMatchObject({ reason: "failed", retry: false });
  });

  it("escapes the HTML version", () => {
    expect(noticeHtml({ ...base, clientName: "A <b> & Co" })).toContain("A &lt;b&gt; &amp; Co");
  });
});

describe("deliveryRecord", () => {
  const now = new Date("2026-12-05T11:00:00Z");
  const limited = { sent: false as const, reason: "quota" as const, retry: true, detail: "429 daily_quota_exceeded" };
  it("records sent with the message id", () => {
    expect(deliveryRecord({ sent: true, messageId: "re_1" }, null, now)).toEqual({ email_status: "sent", email_message_id: "re_1", email_error: null });
  });
  it("keeps a 429 pending for 3 days after the first try, then gives up", () => {
    expect(deliveryRecord(limited, null, now).email_status).toBe("pending");
    expect(deliveryRecord(limited, "2026-12-02T11:00:01Z", now).email_status).toBe("pending");
    const gaveUp = deliveryRecord(limited, "2026-12-02T11:00:00Z", now);
    expect(gaveUp.email_status).toBe("failed");
    expect(gaveUp.email_error).toMatch(/^Gave up after 3 days/);
  });
  it("fails at once on a refusal that will not pass", () => {
    expect(deliveryRecord({ sent: false, reason: "failed", retry: false, detail: "422" }, null, now).email_status).toBe("failed");
  });
});

describe("deliverEmails", () => {
  type Update = { patch: Record<string, unknown>; member: string };
  /**
   * A stand-in for the Supabase client. `claims` are the 'sending' writes made before a send,
   * `updates` are the results recorded after it, `swept` is what the stale-row sweep marks.
   */
  function fakeDb(
    rows: Record<string, unknown>[],
    opts: { stale?: string[]; claimedElsewhere?: string[]; recordFails?: boolean; log?: string[] } = {},
  ) {
    const updates: Update[] = [];
    const claims: Update[] = [];
    const select = {
      eq: () => select,
      or: () => select,
      order: () => select,
      limit: () => select,
      returns: () => Promise.resolve({ data: rows, error: null }),
    };
    const db = {
      from: () => ({
        select: () => select,
        update: (patch: Record<string, unknown>) => {
          const filters: Record<string, unknown> = {};
          const chain = {
            eq: (col: string, v: unknown) => ((filters[col] = v), chain),
            or: () => chain,
            lt: () => chain,
            select: () => chain,
            then: (resolve: (v: unknown) => void) => {
              const member = String(filters.member_id ?? "");
              if (filters.email_status === "sending") {
                resolve({ data: (opts.stale ?? []).map((id) => ({ notice_id: id })), error: null });
              } else if (patch.email_status === "sending") {
                opts.log?.push(`claim ${member}`);
                claims.push({ patch, member });
                resolve({ data: opts.claimedElsewhere?.includes(member) ? [] : [{ notice_id: "n1" }], error: null });
              } else {
                opts.log?.push(`record ${member}`);
                if (opts.recordFails) return resolve({ error: { message: "connection reset" } });
                updates.push({ patch, member });
                resolve({ error: null });
              }
            },
          };
          return chain;
        },
      }),
    } as unknown as SupabaseClient;
    return { db, updates, claims };
  }
  const row = (member: string, extra: Record<string, unknown> = {}) => ({
    notice_id: "n1",
    member_id: member,
    email_first_try_at: null,
    member: { name: member, email: `${member}@example.com`, archived_at: null },
    notice: {
      kind: "contract_notice_deadline",
      due_on: "2027-03-02",
      project_id: "p1",
      contract: { ends_on: "2027-04-01", renewal: "manual", renewal_term_months: null },
      project: { name: "Search retainer", client: { name: "Example Client A" } },
    },
    ...extra,
  });

  it("stops at a 429, records it pending, and leaves the rest for the next run", async () => {
    const { db, updates } = fakeDb([row("a"), row("b"), row("c")]);
    const { fn, calls } = fakeFetch([
      { status: 200, body: { id: "re_a" } },
      { status: 429, body: { name: "monthly_quota_exceeded", message: "quota" } },
    ]);
    const tally = await deliverEmails(db, "w", "e2e", "https://example.com", { config, fetch: fn, pauseMs: 0 });
    expect(calls).toHaveLength(2);
    expect(tally).toMatchObject({ tried: 2, sent: 1, pending: 1, stopped: true });
    expect(updates.map((u) => [u.member, u.patch.email_status, u.patch.email_message_id])).toEqual([
      ["a", "sent", "re_a"],
      ["b", "pending", null],
    ]);
  });

  it("gives up on a delivery pending for 3 days", async () => {
    const { db, updates } = fakeDb([row("a", { email_first_try_at: "2026-11-01T00:00:00Z" })]);
    const { fn } = fakeFetch([{ status: 429, body: { name: "daily_quota_exceeded" } }]);
    await deliverEmails(db, "w", "e2e", "https://example.com", { config, fetch: fn, pauseMs: 0, now: () => new Date("2026-11-05T00:00:00Z") });
    expect(updates[0].patch.email_status).toBe("failed");
    expect(updates[0].patch.email_first_try_at).toBe("2026-11-01T00:00:00Z");
  });

  it("skips a recipient who is no longer an active member and sends nothing without a provider", async () => {
    const { db, updates } = fakeDb([row("a", { member: { name: "a", email: "a@example.com", archived_at: "2026-11-01" } }), row("b")]);
    const { fn, calls } = fakeFetch([{ status: 200, body: { id: "x" } }]);
    await deliverEmails(db, "w", "e2e", "https://example.com", { config: null, fetch: fn, pauseMs: 0 });
    expect(calls).toHaveLength(0);
    expect(updates.map((u) => u.patch.email_status)).toEqual(["skipped", "no_provider"]);
  });

  it("sends nothing for a notice resolved before its email went out", async () => {
    const resolved = row("a");
    (resolved.notice as Record<string, unknown>).resolved_at = "2026-11-30T12:00:00Z";
    const { db, updates } = fakeDb([resolved]);
    const { fn, calls } = fakeFetch([{ status: 200, body: { id: "x" } }]);
    await deliverEmails(db, "w", "e2e", "https://example.com", { config, fetch: fn, pauseMs: 0 });
    expect(calls).toHaveLength(0);
    expect(updates.map((u) => u.patch.email_status)).toEqual(["skipped"]);
  });

  it("records the send with its idempotency key before calling the provider", async () => {
    const log: string[] = [];
    const { db, claims } = fakeDb([row("a")], { log });
    const fn = (async () => {
      log.push("send a");
      return new Response(JSON.stringify({ id: "re_a" }), { status: 200 });
    }) as unknown as typeof fetch;
    await deliverEmails(db, "w", "e2e", "https://example.com", { config, fetch: fn, pauseMs: 0 });
    expect(log).toEqual(["claim a", "send a", "record a"]);
    expect(claims[0].patch).toMatchObject({ email_status: "sending", email_idempotency_key: idempotencyKey("n1", "a") });
  });

  it("does not send a row another run claimed first", async () => {
    const { db } = fakeDb([row("a")], { claimedElsewhere: ["a"] });
    const { fn, calls } = fakeFetch([{ status: 200, body: { id: "x" } }]);
    const tally = await deliverEmails(db, "w", "e2e", "https://example.com", { config, fetch: fn, pauseMs: 0 });
    expect(calls).toHaveLength(0);
    expect(tally.tried).toBe(0);
  });

  it("leaves a send whose result could not be recorded in 'sending', and the next run marks it unconfirmed without resending", async () => {
    // Run 1: the provider accepts the email, then recording 'sent' fails.
    const first = fakeDb([row("a")], { recordFails: true });
    const send = fakeFetch([{ status: 200, body: { id: "re_a" } }]);
    await expect(deliverEmails(first.db, "w", "e2e", "https://example.com", { config, fetch: send.fn, pauseMs: 0 })).rejects.toThrow(
      /Could not record an email result/,
    );
    expect(send.calls).toHaveLength(1);
    expect(first.claims.map((c) => c.patch.email_status)).toEqual(["sending"]);

    // Run 2, a day later: the row is still 'sending', so the recipients query does not return it,
    // and the sweep marks it unconfirmed. Nothing is sent and the provider is not asked.
    const second = fakeDb([], { stale: ["n1"] });
    const again = fakeFetch([{ status: 200, body: { id: "re_b" } }]);
    const tally = await deliverEmails(second.db, "w", "e2e", "https://example.com", {
      config,
      fetch: again.fn,
      pauseMs: 0,
      now: () => new Date(Date.now() + 86_400_000),
    });
    expect(again.calls).toHaveLength(0);
    expect(tally).toMatchObject({ tried: 0, unconfirmed: 1 });
  });
});
