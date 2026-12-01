import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

let signedIn = false;
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getClaims: async () => ({ data: signedIn ? { claims: { sub: "00000000-0000-4000-8000-000000000001" } } : null }) },
  }),
}));
vi.mock("@/lib/supabase/env", () => ({ supabaseUrl: () => "https://example.supabase.test", supabasePublishableKey: () => "test" }));

const { needsSession, proxy } = await import("./proxy");

async function visit(path: string) {
  const res = await proxy(new NextRequest(new URL(path, "https://time.example.com")));
  return { status: res.status, location: res.headers.get("location") };
}

describe("proxy", () => {
  beforeEach(() => {
    signedIn = false;
  });

  it("lets signed-out visitors reach the home, privacy, terms, help and sign-in pages", async () => {
    for (const path of ["/", "/privacy", "/terms", "/help", "/help/add-your-team", "/sign-in"]) {
      expect(needsSession(path)).toBe(false);
      expect((await visit(path)).location).toBeNull();
    }
  });

  it("still sends signed-out visitors of workspace pages and /start to sign-in", async () => {
    expect(await visit("/w/example/time")).toEqual({ status: 307, location: "https://time.example.com/sign-in?next=%2Fw%2Fexample%2Ftime" });
    expect((await visit("/start")).location).toBe("https://time.example.com/sign-in?next=%2Fstart");
  });

  it("sends a signed-in person from the home page on through sign-in to their workspace", async () => {
    signedIn = true;
    expect(await visit("/")).toEqual({ status: 307, location: "https://time.example.com/sign-in" });
    expect((await visit("/privacy")).location).toBeNull();
    expect((await visit("/w/example/time")).location).toBeNull();
  });
});
