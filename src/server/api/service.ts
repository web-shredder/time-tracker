import "server-only";
import { createServiceSupabase } from "@/lib/supabase/service";
import { rpcRows } from "../reports/shared";
import { readApi, type ApiResult, type ReadDeps, type TokenRow } from "./read";

// The read API's reads with the service role (src/server/api/read.ts explains the access rule).
// The service client is used only for api_token_authenticate, the public.api_* functions and the
// workspace's time zone, each with the workspace id the token authenticated for.

export async function serveRead(slug: string, resource: string, authorization: string | null, params: URLSearchParams): Promise<ApiResult> {
  const db = createServiceSupabase();
  const deps: ReadDeps = {
    async authenticate(hash) {
      const { data, error } = await db.rpc("api_token_authenticate", { p_hash: hash });
      if (error) throw new Error("api_token_authenticate failed");
      return ((Array.isArray(data) ? data[0] : null) as TokenRow | null) ?? null;
    },
    rpc: (fn, args) => rpcRows(db, fn, args),
    async timezone(workspaceId) {
      const { data } = await db.from("workspaces").select("timezone").eq("id", workspaceId).single();
      return (data?.timezone as string) ?? "UTC";
    },
  };
  return readApi(slug, resource, authorization, params, deps);
}
