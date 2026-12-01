import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { supabaseUrl } from "./env";

/**
 * Supabase client with the secret key. It bypasses row-level security, so only the Harvest
 * import, development scripts, the assistant's usage row (src/server/assistant/usage.ts, which
 * inserts into a table nobody may write through the API) and the Google Calendar token store
 * (src/server/calendar/store.ts, whose token columns the API role cannot read) and the invitation
 * email record (src/server/invitations, after the action checked the caller may invite) use it. The token
 * store reads and writes only the rows of the member id from the caller's own session. Never use
 * it to read or write data on behalf of a person otherwise.
 */
export function createServiceSupabase(): SupabaseClient {
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!key) throw new Error("Missing environment variable SUPABASE_SECRET_KEY.");
  return createClient(supabaseUrl(), key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
