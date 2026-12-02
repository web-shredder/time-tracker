import { beforeEach, describe, expect, it, vi } from "vitest";

// On a request for the public demo, the routes and actions that spend money, upload files, send
// email or reach another service refuse before they touch the database or the service. The demo
// header is what the proxy adds (src/lib/demo/token.ts); the session and database are fakes that
// record any use.

process.env.SUPABASE_SECRET_KEY = "test-secret-key";
const { DEMO_HEADER, demoHeaderValue } = await import("@/lib/demo/token");

let demo = true;
const touched: string[] = [];

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ refresh: () => undefined, revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(demo ? { [DEMO_HEADER]: demoHeaderValue("demo")! } : {}),
  cookies: async () => ({ getAll: () => [], set: () => undefined, delete: () => undefined }),
}));
vi.mock("@/lib/session", () => ({
  requireMember: async () => {
    touched.push("session");
    return { workspaceId: "00000000-0000-4000-8000-000000000001", slug: "demo", name: "Demo", memberId: "00000000-0000-4000-8000-000000000002", role: "owner" };
  },
  getSession: async () => {
    touched.push("session");
    return null;
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => {
    touched.push("database");
    throw new Error("database reached");
  },
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceSupabase: () => {
    touched.push("secret key");
    throw new Error("secret key reached");
  },
}));

const ctx = { params: Promise.resolve({ slug: "demo", resource: "clients", id: "00000000-0000-4000-8000-0000000000aa" }) };

beforeEach(() => {
  demo = true;
  touched.length = 0;
});

describe("refusals in the public demo", () => {
  it("the assistant refuses before reading the session or spending", async () => {
    const { POST } = await import("@/app/api/w/[slug]/assistant/route");
    const res = await POST(new Request("https://time.example.com/api/w/demo/assistant", { method: "POST", body: "{}" }), ctx as never);
    expect(res.status).toBe(403);
    expect(await res.text()).toMatch(/off in the demo/);
    expect(touched).toEqual([]);
  });

  it("the read API, the AI usage API and the export refuse", async () => {
    const v1 = await import("@/app/api/w/[slug]/v1/[resource]/route");
    const usage = await import("@/app/api/w/[slug]/usage/route");
    const exp = await import("@/app/api/w/[slug]/export/route");
    expect((await v1.GET(new Request("https://time.example.com/api/w/demo/v1/clients"), ctx as never)).status).toBe(403);
    expect((await usage.POST(new Request("https://time.example.com/api/w/demo/usage", { method: "POST", body: "[]" }), ctx as never)).status).toBe(403);
    expect((await exp.GET(new Request("https://time.example.com/api/w/demo/export"), ctx as never)).status).toBe(403);
    expect(touched).toEqual([]);
  });

  it("logo uploads, invitations, Asana and the Harvest import refuse before the secret key", async () => {
    const form = new FormData();
    form.set("file", new File([new Uint8Array([137, 80, 78, 71])], "logo.png", { type: "image/png" }));
    const { uploadWorkspaceLogo, refreshWorkspaceLogo } = await import("@/server/workspace");
    const { uploadClientLogo } = await import("@/server/clients");
    const { inviteMember, resendInvitation } = await import("@/server/members");
    const { connectAsana } = await import("@/server/asana/actions");
    const { startHarvestImport } = await import("@/server/harvest-import");
    const { requestWorkspaceDeletion, requestAccountDeletion } = await import("@/server/deletion/actions");
    const results = [
      await uploadWorkspaceLogo("demo", form),
      await refreshWorkspaceLogo("demo"),
      await uploadClientLogo("demo", "00000000-0000-4000-8000-0000000000aa", form),
      await inviteMember("demo", "new@example.com", "New", "member"),
      await resendInvitation("demo", "00000000-0000-4000-8000-0000000000aa"),
      await connectAsana("demo", "0/abcdefghijklmnop"),
      await startHarvestImport("demo", { options: {} as never }),
      await requestWorkspaceDeletion("demo", "Demo"),
      await requestAccountDeletion("delete my account"),
    ];
    for (const r of results) expect(r).toEqual({ ok: false, error: "The demo is read-only." });
    expect(touched).toEqual([]);
  });

  it("storing a logo file throws in the demo", async () => {
    const { storeLogo } = await import("@/server/logos/store");
    await expect(storeLogo("00000000-0000-4000-8000-000000000001", { bytes: new Uint8Array([1]), contentType: "image/png", ext: "png" })).rejects.toThrow(
      "The demo is read-only.",
    );
    expect(touched).toEqual([]);
  });

  it("outside the demo the same action goes on to the session", async () => {
    demo = false;
    const { refreshWorkspaceLogo } = await import("@/server/workspace");
    await refreshWorkspaceLogo("demo").catch(() => undefined);
    expect(touched).toContain("session");
  });
});
