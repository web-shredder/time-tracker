import { beforeEach, describe, expect, it, vi } from "vitest";

// The public estimate page's Accept and Decline refuse an estimate of the public demo workspace
// before the answer is written; any other workspace's estimate goes on to decide_estimate.

let demo = true;
const rpcCalls: string[] = [];

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ origin: "https://time.example.com" }) }));
vi.mock("@/server/invitations/deliver", () => ({ linkOrigin: async () => "https://time.example.com" }));
vi.mock("./load", () => ({ allowPublicRequest: async () => true, visitorKey: async () => ({ key: "k", ip: "192.0.2.1" }) }));
vi.mock("@/lib/supabase/service", () => ({
  createServiceSupabase: () => ({
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: table === "estimates" ? { workspace_id: "00000000-0000-4000-8000-000000000001" } : { public_demo: demo }, error: null }),
        }),
      }),
    }),
    rpc: async (name: string) => {
      rpcCalls.push(name);
      return { data: "accepted", error: null };
    },
  }),
}));

const token = "a".repeat(64);

beforeEach(() => {
  demo = true;
  rpcCalls.length = 0;
});

describe("decideEstimate", () => {
  it("refuses an estimate of the public demo without writing", async () => {
    const { decideEstimate } = await import("./public-actions");
    expect(await decideEstimate(token, "accepted", "A visitor")).toEqual({ ok: false, error: "The demo is read-only." });
    expect(rpcCalls).toEqual([]);
  });

  it("records the answer for any other workspace", async () => {
    demo = false;
    const { decideEstimate } = await import("./public-actions");
    expect(await decideEstimate(token, "accepted", "A client")).toEqual({ ok: true, decision: "accepted" });
    expect(rpcCalls).toEqual(["decide_estimate"]);
  });
});
