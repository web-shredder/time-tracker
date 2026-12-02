"use server";

import { createHash } from "node:crypto";
import { headers } from "next/headers";
import { DEMO_READ_ONLY } from "@/lib/demo/request";
import { createServiceSupabase } from "@/lib/supabase/service";
import { linkOrigin } from "@/server/invitations/deliver";
import { allowPublicRequest, visitorKey } from "./load";

// The client's Accept and Decline on a public estimate page. No account: the random token is the
// only key. Repeats are refused by the database (only a sent estimate can be answered, once).
// Cross-site posts are refused twice: Next.js checks a server action's Origin against the host,
// and this checks it against the trusted origin (APP_URL or the production domain). Each address
// gets 60 public requests a minute per server instance. An estimate in the public demo workspace
// cannot be answered: a demo visitor can copy its link, and the answer would be written with the
// secret key, which the database's demo guard (migration 0057) lets through.

export type DecideResult = { ok: true; decision: "accepted" | "declined" } | { ok: false; error: string };

const TOKEN = /^[0-9a-f]{64}$/;

export async function decideEstimate(token: string, decision: "accepted" | "declined", name: string): Promise<DecideResult> {
  if (typeof token !== "string" || !TOKEN.test(token) || (decision !== "accepted" && decision !== "declined")) {
    return { ok: false, error: "This estimate is no longer available." };
  }
  if (!(await allowPublicRequest())) return { ok: false, error: "Too many requests. Wait a minute and try again." };
  const origin = await linkOrigin();
  const h = await headers();
  const from = h.get("origin");
  if (!origin || !from || from.replace(/\/+$/, "") !== origin.replace(/\/+$/, "")) {
    return { ok: false, error: "This answer could not be recorded from this page. Open the link from the email again." };
  }
  const clean = String(name ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (clean.length < 1 || clean.length > 120) return { ok: false, error: "Type your name." };
  const service = createServiceSupabase();
  const { data: est } = await service.from("estimates").select("workspace_id").eq("public_token_hash", createHash("sha256").update(token).digest("hex")).maybeSingle();
  if (est) {
    const { data: ws } = await service.from("workspaces").select("public_demo").eq("id", (est as { workspace_id: string }).workspace_id).maybeSingle();
    if ((ws as { public_demo: boolean } | null)?.public_demo) return { ok: false, error: DEMO_READ_ONLY };
  }
  const { ip } = await visitorKey();
  const { data, error } = await service.rpc("decide_estimate", { p_token: token, p_decision: decision, p_name: clean, p_ip: ip });
  if (error) return { ok: false, error: "The answer could not be recorded. Try again." };
  if (data === "accepted" || data === "declined") return { ok: true, decision: data };
  if (data === "decided") return { ok: false, error: "This estimate was already answered." };
  if (data === "name") return { ok: false, error: "Type your name." };
  return { ok: false, error: "This estimate is no longer available." };
}
