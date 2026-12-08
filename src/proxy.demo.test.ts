import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_HEADER, demoCookieValue, readDemoHeader } from "@/lib/demo/token";

// The proxy's part of the public demo: /demo is a page the proxy passes on; a same-origin POST to
// /demo/start from a person's browser sets the cookie and redirects, only when a workspace is the
// demo; crawlers, GETs and posts from other websites get no cookie; and only the demo workspace's
// own paths run as the demo.

let demoSlug: string | null = null;
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getClaims: async () => ({ data: null }) } }) }));
vi.mock("@/lib/supabase/env", () => ({ supabaseUrl: () => "https://example.supabase.test", supabasePublishableKey: () => "test" }));
vi.stubGlobal("fetch", async () => new Response(JSON.stringify(demoSlug), { status: 200 }));
process.env.SUPABASE_SECRET_KEY = "test-secret-key";

const { proxy, resetDemoCache } = await import("./proxy");

let ip = 0;
const BROWSER = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

async function visit(path: string, cookie?: string, headers: Record<string, string> = {}, method = "GET") {
  const req = new NextRequest(new URL(path, "https://time.example.com"), {
    method,
    headers: { "x-forwarded-for": `203.0.113.${(ip++ % 200) + 1}`, "user-agent": BROWSER, ...(cookie ? { cookie } : {}), ...headers },
  });
  return proxy(req);
}

/** The form post from the /demo page in a person's browser. */
function start(headers: Record<string, string> = {}) {
  return visit("/demo/start", undefined, { origin: "https://time.example.com", host: "time.example.com", "sec-fetch-site": "same-origin", ...headers }, "POST");
}

describe("proxy and the public demo", () => {
  beforeEach(() => {
    resetDemoCache();
    demoSlug = null;
  });

  it("passes /demo on to its page without a cookie or a redirect, for people and crawlers", async () => {
    demoSlug = "demo";
    for (const ua of [BROWSER, "facebookexternalhit/1.1", "Twitterbot/1.0", "Slackbot-LinkExpanding 1.0", "LinkedInBot/1.0"]) {
      const res = await visit("/demo", undefined, { "user-agent": ua });
      expect(res.headers.get("location")).toBeNull();
      expect(res.headers.get("set-cookie")).toBeNull();
    }
  });

  it("answers a start with not found when no workspace is the demo", async () => {
    const res = await start();
    expect(res.status).toBe(404);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("sets the demo cookie on a same-origin post to /demo/start and sends the visitor to the demo's Time screen", async () => {
    demoSlug = "demo";
    const res = await start();
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://time.example.com/w/demo/time");
    const cookie = res.cookies.get("tt_demo");
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe("lax");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
  });

  it("starts no demo for a GET, a crawler or a post from another website", async () => {
    demoSlug = "demo";
    const get = await visit("/demo/start");
    expect(get.status).toBe(303);
    expect(get.headers.get("location")).toBe("https://time.example.com/demo");
    expect(get.headers.get("set-cookie")).toBeNull();

    for (const ua of ["Googlebot/2.1 (+http://www.google.com/bot.html)", "facebookexternalhit/1.1", "Slackbot-LinkExpanding 1.0", ""]) {
      const res = await start({ "user-agent": ua });
      expect(res.headers.get("location")).toBe("https://time.example.com/demo");
      expect(res.headers.get("set-cookie")).toBeNull();
    }

    const crossSite = await start({ origin: "https://other.example.net", "sec-fetch-site": "cross-site" });
    expect(crossSite.status).toBe(403);
    expect(crossSite.headers.get("set-cookie")).toBeNull();
    const otherOrigin = await start({ origin: "https://other.example.net", "sec-fetch-site": "" });
    expect(otherOrigin.status).toBe(403);
    const sameSite = await start({ "sec-fetch-site": "same-site" });
    expect(sameSite.status).toBe(403);
  });

  it("runs only the demo workspace's paths as the demo, and never trusts a demo header from the browser", async () => {
    const cookie = `tt_demo=${demoCookieValue("demo")}`;
    const demo = await visit("/w/demo/time", cookie);
    expect(demo.headers.get("location")).toBeNull();
    expect(readDemoHeader(demo.headers.get(`x-middleware-request-${DEMO_HEADER}`))).toBe("demo");
    expect(demo.headers.get("x-robots-tag")).toContain("noindex");

    // Another workspace, account pages: signed out, so sign in.
    for (const path of ["/w/e2e/time", "/account", "/install", "/start", "/workspaces"]) {
      expect((await visit(path, cookie)).headers.get("location")).toContain("/sign-in");
    }
    // A forged header without the cookie: removed, and the page asks for a sign-in.
    const forged = await visit("/w/demo/time", undefined, { [DEMO_HEADER]: "demo.forged" });
    expect(forged.headers.get("location")).toContain("/sign-in");
    expect(forged.headers.get(`x-middleware-request-${DEMO_HEADER}`)).toBeNull();
  });

  it("limits starting the demo per address", async () => {
    demoSlug = "demo";
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      const req = new NextRequest(new URL("/demo/start", "https://time.example.com"), {
        method: "POST",
        headers: { "x-forwarded-for": "198.51.100.7", "user-agent": BROWSER, origin: "https://time.example.com", host: "time.example.com" },
      });
      statuses.push((await proxy(req)).status);
    }
    expect(statuses.filter((s) => s === 429).length).toBe(2);
  });
});
