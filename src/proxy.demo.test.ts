import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_HEADER, demoCookieValue, readDemoHeader } from "@/lib/demo/token";

// The proxy's part of the public demo: /demo sets the cookie and redirects only when a workspace is
// the demo (otherwise the request reaches the not-found page), and only the demo workspace's own
// paths run as the demo.

let demoSlug: string | null = null;
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getClaims: async () => ({ data: null }) } }) }));
vi.mock("@/lib/supabase/env", () => ({ supabaseUrl: () => "https://example.supabase.test", supabasePublishableKey: () => "test" }));
vi.stubGlobal("fetch", async () => new Response(JSON.stringify(demoSlug), { status: 200 }));
process.env.SUPABASE_SECRET_KEY = "test-secret-key";

const { proxy, resetDemoCache } = await import("./proxy");

let ip = 0;
async function visit(path: string, cookie?: string, headers: Record<string, string> = {}) {
  const req = new NextRequest(new URL(path, "https://time.example.com"), {
    headers: { "x-forwarded-for": `203.0.113.${(ip++ % 200) + 1}`, ...(cookie ? { cookie } : {}), ...headers },
  });
  return proxy(req);
}

describe("proxy and the public demo", () => {
  beforeEach(() => {
    resetDemoCache();
    demoSlug = null;
  });

  it("answers /demo with the not-found page when no workspace is the demo", async () => {
    const res = await visit("/demo");
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("sets the demo cookie at /demo and sends the visitor to the demo's Time screen", async () => {
    demoSlug = "demo";
    const res = await visit("/demo");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://time.example.com/w/demo/time");
    const cookie = res.cookies.get("tt_demo");
    expect(cookie?.httpOnly).toBe(true);
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
  });

  it("runs only the demo workspace's paths as the demo, and never trusts a demo header from the browser", async () => {
    const cookie = `tt_demo=${demoCookieValue("demo")}`;
    const demo = await visit("/w/demo/time", cookie);
    expect(demo.headers.get("location")).toBeNull();
    expect(readDemoHeader(demo.headers.get(`x-middleware-request-${DEMO_HEADER}`))).toBe("demo");
    expect(demo.headers.get("x-robots-tag")).toContain("noindex");

    // Another workspace, account pages: signed out, so sign in.
    for (const path of ["/w/e2e/time", "/account", "/install", "/start"]) {
      expect((await visit(path, cookie)).headers.get("location")).toContain("/sign-in");
    }
    // A forged header without the cookie: removed, and the page asks for a sign-in.
    const forged = await visit("/w/demo/time", undefined, { [DEMO_HEADER]: "demo.forged" });
    expect(forged.headers.get("location")).toContain("/sign-in");
    expect(forged.headers.get(`x-middleware-request-${DEMO_HEADER}`)).toBeNull();
  });

  it("limits /demo per address", async () => {
    demoSlug = "demo";
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      const req = new NextRequest(new URL("/demo", "https://time.example.com"), { headers: { "x-forwarded-for": "198.51.100.7" } });
      statuses.push((await proxy(req)).status);
    }
    expect(statuses.filter((s) => s === 429).length).toBe(2);
  });
});
