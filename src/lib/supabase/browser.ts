import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabasePublishableKey, supabaseUrl } from "./env";

let client: SupabaseClient | undefined;

/** Supabase client for Client Components. One instance per browser tab. */
export function createBrowserSupabase(): SupabaseClient {
  client ??= createBrowserClient(supabaseUrl(), supabasePublishableKey());
  return client;
}
