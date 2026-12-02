import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Session } from "../session";

// The person an /api/v2 request acts as (src/server/harvest-api). While a request handler runs
// inside runAsApiCaller, createServerSupabase returns that person's Supabase client and getSession
// returns that person's session limited to the token's workspace, so the app's own server functions
// run unchanged, as that person, under row-level security. Nothing else sets the store, so a
// signed-in page never sees it.

export type ApiCaller = { session: Session; supabase: SupabaseClient };

const store = new AsyncLocalStorage<ApiCaller>();

export function runAsApiCaller<T>(caller: ApiCaller, fn: () => Promise<T>): Promise<T> {
  return store.run(caller, fn);
}

export function currentApiCaller(): ApiCaller | undefined {
  return store.getStore();
}
