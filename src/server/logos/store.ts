import "server-only";
import { randomUUID } from "node:crypto";
import { createServiceSupabase } from "@/lib/supabase/service";
import { assertNotDemo } from "@/server/demo/guard";
import { LOGO_BUCKET, LOGO_PATH, logoUrl } from "./url";

export { logoUrl };

export type LogoFile = { bytes: Uint8Array; contentType: string; ext: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Uploads a logo to the logos bucket at <workspaceId>/<random uuid>.<ext> with the service key
 * and returns its path. Callers check the person's role and the row's workspace first.
 */
export async function storeLogo(workspaceId: string, file: LogoFile): Promise<string> {
  await assertNotDemo();
  if (!UUID.test(workspaceId)) throw new Error("storeLogo: bad workspace id");
  const path = `${workspaceId}/${randomUUID()}.${file.ext}`;
  if (!LOGO_PATH.test(path)) throw new Error("storeLogo: bad extension");
  const { error } = await createServiceSupabase()
    .storage.from(LOGO_BUCKET)
    .upload(path, file.bytes, { contentType: file.contentType, cacheControl: "31536000", upsert: false });
  if (error) throw new Error(`Could not store the logo: ${error.message}`);
  return path;
}

/** Deletes a logo object. Paths that the app would not have written are ignored. */
export async function removeLogo(path: string | null | undefined): Promise<void> {
  if (!path || !LOGO_PATH.test(path)) return;
  // A person with write access to one row can point that row's logo_path at another row's
  // object, so the object is deleted only when no client or workspace row still refers to it.
  const service = createServiceSupabase();
  const [clients, workspaces] = await Promise.all([
    service.from("clients").select("id", { count: "exact", head: true }).eq("logo_path", path),
    service.from("workspaces").select("id", { count: "exact", head: true }).eq("logo_path", path),
  ]);
  if (clients.error || workspaces.error) return;
  if ((clients.count ?? 0) + (workspaces.count ?? 0) > 0) return;
  const { error } = await createServiceSupabase().storage.from(LOGO_BUCKET).remove([path]);
  if (error) console.error("Could not remove a logo object", error.message);
}
