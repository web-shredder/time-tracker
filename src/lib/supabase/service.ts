import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { supabaseUrl } from "./env";

/**
 * Supabase client with the secret key. It bypasses row-level security, so only the Harvest
 * import, development scripts and the assistant's usage row (src/server/assistant/usage.ts,
 * which inserts into a table nobody may write through the API) use it. Never use it to read or
 * write data on behalf of a person.
 */
export function createServiceSupabase(): SupabaseClient {
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!key) throw new Error("Missing environment variable SUPABASE_SECRET_KEY.");
  return createClient(supabaseUrl(), key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
