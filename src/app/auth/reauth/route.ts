import { NextResponse, type NextRequest } from "next/server";
import { safeNext } from "@/lib/safe-next";
import { createServerSupabase } from "@/lib/supabase/server";

/**
 * "Sign in again" before a deletion: ends this session and opens /sign-in with the page to return
 * to. The new sign-in sets a new sign-in time in the access token (the amr claim), which the
 * deletion functions check (migration 0040). POST only, so a link or prefetch cannot sign out.
 */
export async function POST(request: NextRequest) {
  const form = await request.formData().catch(() => null);
  const next = safeNext(typeof form?.get("next") === "string" ? String(form?.get("next")) : null);
  const supabase = await createServerSupabase();
  await supabase.auth.signOut({ scope: "local" });
  const url = new URL("/sign-in", request.url);
  url.searchParams.set("reauth", "1");
  if (next) url.searchParams.set("next", next);
  return NextResponse.redirect(url, { status: 303 });
}
