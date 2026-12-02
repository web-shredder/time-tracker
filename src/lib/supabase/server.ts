import "server-only";
import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { currentApiCaller } from "../api-caller/store";
import { supabasePublishableKey, supabaseUrl } from "./env";

/**
 * Supabase client for Server Components, Server Actions and Route Handlers, acting as the
 * signed-in person. Row-level security applies to every query it makes.
 * Server Components cannot write cookies; the proxy refreshes the session before they render.
 */
export async function createServerSupabase(): Promise<SupabaseClient> {
  // An /api/v2 request acts as its token's person (src/lib/api-caller/store.ts).
  const caller = currentApiCaller();
  if (caller) return caller.supabase;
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
