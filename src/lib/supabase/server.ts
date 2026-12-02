import "server-only";
import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { demoClient } from "@/server/demo/session";
import { currentApiCaller } from "../api-caller/store";
import { demoRequestSlug } from "../demo/request";
import { supabasePublishableKey, supabaseUrl } from "./env";

/**
 * Supabase client for Server Components, Server Actions and Route Handlers, acting as the
 * signed-in person. Row-level security applies to every query it makes.
 * Server Components cannot write cookies; the proxy refreshes the session before they render.
 *
 * On a request for the public demo (src/lib/demo/request.ts) it acts as the demo identity, whose
 * session only the server holds (src/server/demo/session.ts): it reads the demo workspace, and the
 * database refuses every write it makes (migration 0057).
 */
export async function createServerSupabase(): Promise<SupabaseClient> {
  // An /api/v2 request acts as its token's person (src/lib/api-caller/store.ts).
  const caller = currentApiCaller();
  if (caller) return caller.supabase;
  const demoSlug = await demoRequestSlug();
  if (demoSlug) {
    const demo = await demoClient(demoSlug);
    // The demo was turned off since the cookie was set: its pages are gone.
    if (!demo) notFound();
    return demo.client;
  }
  return createAccountSupabase();
}

/** The visitor's own session from their cookies, also on a demo request. */
export async function createAccountSupabase(): Promise<SupabaseClient> {
  const cookieStore = await cookies();
  return createServerClient(supabaseUrl(), supabasePublishableKey(), {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Called from a Server Component, where cookies are read-only. The proxy has
          // already refreshed the session for this request.
        }
      },
    },
  });
}
