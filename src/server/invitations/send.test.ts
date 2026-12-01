// Invitation emails with an in-memory store, an injected fetch and a fixed clock. Nothing here
// calls Resend. The limits themselves are enforced by public.reserve_invitation_send, tested in
// tests/db/invitations.test.ts; the store here answers as that function does.
import { describe, expect, it } from "vitest";
import { trustedOrigin } from "../email/origin";
import { dryRunOutbox, emailConfig, type EmailConfig } from "../email/send";
import { cleanEmailName, invitationEmail, invitationLink } from "./email";
import { installationLimit, sendInvitation, type InvitationStatus, type InvitationStore, type Refusal, type Reservation } from "./send";

const WS = "11111111-1111-4111-8111-111111111111";
const PERSON = "22222222-2222-4222-8222-222222222222";
const INVITER = "33333333-3333-4333-8333-333333333333";
const config: EmailConfig = { apiKey: "test-key", from: "Agency time tracker <notices@example.com>", replyTo: null };

type Row = { id: string; status: InvitationStatus; messageId?: string | null; error?: string | null; reservation: Reservation };

function memoryStore(member: { email: string; name: string; signedIn?: boolean; archived?: boolean } | null = { email: "jordan@example.com", name: "Jordan Example" }, refuse: Refusal | null = null) {
  const rows: Row[] = [];
  const reservations: Reservation[] = [];
  const store: InvitationStore = {
    async member() {
      return member ? { email: member.email, name: member.name, signedIn: member.signedIn ?? false, archived: member.archived ?? false } : null;
    },
    async reserve(r) {
      reservations.push(r);
      if (refuse) return { refusal: refuse };
      const id = `row-${rows.length + 1}`;
      rows.push({ id, status: "sending", reservation: r });
      return { id };
    },
    async update(id, patch) {
      Object.assign(rows.find((r) => r.id === id)!, patch);
    },
  };
  return { store, rows, reservations };
}

function fakeFetch(status = 200, body: object = { id: "msg_1" }) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const req = {
  workspaceId: WS,
  slug: "example-agency",
  workspaceName: "Example Agency",
  memberId: PERSON,
  sentBy: INVITER,
  inviterName: "Alex Example",
  inviterEmail: "alex@example.com",
  productName: "Agency time tracker",
  origin: "https://time.example.com",
};

describe("links in emails", () => {
  it("come from APP_URL or the production domain, never from a forged Host header in production", () => {
    const forged = { host: "evil.example.net", proto: "https" };
    expect(trustedOrigin({ APP_URL: "https://time.example.com/", NODE_ENV: "production" }, forged)).toBe("https://time.example.com");
    expect(trustedOrigin({ VERCEL_PROJECT_PRODUCTION_URL: "time.example.com", NODE_ENV: "production" }, forged)).toBe("https://time.example.com");
    expect(trustedOrigin({ NODE_ENV: "production" }, forged)).toBeNull();
    expect(trustedOrigin({ NODE_ENV: "development" }, { host: "localhost:3000", proto: null })).toBe("http://localhost:3000");
    expect(trustedOrigin({ NODE_ENV: "development" })).toBeNull();
  });
});

describe("invitation email text", () => {
  it("keeps the inviter's words out of the subject and labels them in the body", () => {
    const link = invitationLink("https://time.example.com", "example-agency");
    expect(link).toBe("https://time.example.com/sign-in?next=%2Fw%2Fexample-agency%2Ftime");
    const m = invitationEmail({ inviterName: "Alex Example", inviterEmail: "alex@example.com", workspaceName: "Example Agency", productName: "Agency time tracker", email: "jordan@example.com", link });
    expect(m.subject).toBe("You are invited to a workspace on Agency time tracker");
    expect(m.text).toBe(
      [
        "You are invited to a workspace on Agency time tracker.",
        "Workspace: Example Agency",
        "Invited by: Alex Example (alex@example.com)",
        "These names were entered by the person who invited you.",
        "To join, sign in with Google using this email address, jordan@example.com.",
        "",
        `Sign in: ${link}`,
        "",
        "If you do not know the person who invited you, you can ignore this email.",
        "",
      ].join("\n"),
    );
    expect(m.html).not.toMatch(/<img|src=|url\(/i);
  });

  it("strips links, email addresses, phone numbers and control characters from the names, at most 80 characters, escaped in HTML", () => {
    expect(cleanEmailName("Payroll\u0000 team: verify at https://evil.example.net/login or www.evil.example.net")).toBe("Payroll team: verify at or");
    expect(cleanEmailName("Call +1 (555) 010-2030 or write billing@evil.example.net")).toBe("Call or write");
    expect(cleanEmailName("Visit evil-bank.com/reset now")).toBe("Visit now");
    expect(cleanEmailName("x".repeat(200))).toHaveLength(80);
    const m = invitationEmail({ inviterName: "<b>Alex</b>", inviterEmail: null, workspaceName: "A & B", productName: "Tracker", email: "j@example.com", link: "https://x.example/sign-in" });
    expect(m.html).toContain("Invited by: &lt;b&gt;Alex&lt;/b&gt;");
    expect(m.html).toContain("Workspace: A &amp; B");
    expect(m.subject).toBe("You are invited to a workspace on Tracker");
  });
});

describe("sendInvitation", () => {
  it("sends one email after the database reserved it, with the person's 10-minute idempotency key and every limit", async () => {
    const { store, rows, reservations } = memoryStore();
    const f = fakeFetch();
    const out = await sendInvitation(store, req, { config, fetch: f.fn, now: () => new Date("2026-12-01T15:03:00Z"), env: {} });
    expect(out).toEqual({ status: "sent", at: "2026-12-01T15:03:00.000Z", link: "https://time.example.com/sign-in?next=%2Fw%2Fexample-agency%2Ftime" });
    const window = Math.floor(Date.parse("2026-12-01T15:03:00Z") / 600_000);
    expect(reservations[0]).toEqual({
      workspaceId: WS,
      memberId: PERSON,
      email: "jordan@example.com",
      sentBy: INVITER,
      sentByEmail: "alex@example.com",
      idempotencyKey: `invite-${PERSON}-${window}`,
      installationAdmin: false,
      limits: { personMinutes: 10, workspace: 20, inviter: 30, installation: 300 },
    });
    expect((f.calls[0].init.headers as Record<string, string>)["Idempotency-Key"]).toBe(`invite-${PERSON}-${window}`);
    expect(JSON.parse(String(f.calls[0].init.body)).subject).toBe("You are invited to a workspace on Agency time tracker");
    expect(rows[0]).toMatchObject({ status: "sent", messageId: "msg_1" });
  });

  it("sends nothing when the database refuses the reservation", async () => {
    for (const refusal of ["person", "workspace", "inviter", "installation"] as const) {
      const { store } = memoryStore(undefined, refusal);
      const f = fakeFetch();
      const out = await sendInvitation(store, req, { config, fetch: f.fn });
      expect(out.status).toBe("refused");
      expect(f.calls).toHaveLength(0);
    }
    const { store } = memoryStore(undefined, "not_allowed");
    const f = fakeFetch();
    expect(await sendInvitation(store, req, { config, fetch: f.fn })).toEqual({ status: "link_only", link: expect.stringContaining("/sign-in?next=") });
    expect(f.calls).toHaveLength(0);
  });

  it("reads the installation cap from INVITATION_EMAILS_PER_DAY", () => {
    expect(installationLimit({})).toBe(300);
    expect(installationLimit({ INVITATION_EMAILS_PER_DAY: "50" })).toBe(50);
    expect(installationLimit({ INVITATION_EMAILS_PER_DAY: "lots" })).toBe(300);
  });

  it("sends nothing and reserves nothing without an email provider", async () => {
    const { store, reservations } = memoryStore();
    const f = fakeFetch();
    const out = await sendInvitation(store, req, { config: null, fetch: f.fn });
    expect(out.status).toBe("no_provider");
    expect(f.calls).toHaveLength(0);
    expect(reservations).toHaveLength(0);
  });

  it("never emails a person who has signed in, or an archived person", async () => {
    for (const member of [{ email: "j@example.com", name: "Jordan", signedIn: true }, { email: "j@example.com", name: "Jordan", archived: true }]) {
      const { store, reservations } = memoryStore(member);
      const f = fakeFetch();
      expect((await sendInvitation(store, req, { config, fetch: f.fn })).status).toBe("refused");
      expect(f.calls).toHaveLength(0);
      expect(reservations).toHaveLength(0);
    }
  });

  it("records a quota refusal and says to copy the link", async () => {
    const { store, rows } = memoryStore();
    const out = await sendInvitation(store, req, { config, fetch: fakeFetch(429, { name: "daily_quota_exceeded", message: "quota" }).fn });
    expect(out).toMatchObject({ status: "failed", error: expect.stringMatching(/Copy the link instead/) });
    expect(rows[0]).toMatchObject({ status: "quota" });
  });

  it("in a dry run records the message and calls no provider", async () => {
    const dry = emailConfig({ RESEND_API_KEY: "k", BRAND_EMAIL_FROM: "notices@example.com", EMAIL_DRY_RUN: "1" });
    expect(dry?.dryRun).toBe(true);
    expect(emailConfig({ RESEND_API_KEY: "k", BRAND_EMAIL_FROM: "notices@example.com" })?.dryRun).toBeUndefined();
    expect(emailConfig({ RESEND_API_KEY: "k", BRAND_EMAIL_FROM: "notices@example.com", EMAIL_DRY_RUN: "true" })?.dryRun).toBeUndefined();
    const { store, rows } = memoryStore();
    const f = fakeFetch();
    const before = dryRunOutbox.length;
    expect((await sendInvitation(store, req, { config: dry, fetch: f.fn })).status).toBe("sent");
    expect(f.calls).toHaveLength(0);
    expect(dryRunOutbox.length).toBe(before + 1);
    expect(rows[0].messageId).toMatch(/^dry-run-/);
  });
});
