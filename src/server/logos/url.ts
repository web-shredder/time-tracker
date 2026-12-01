import { supabaseUrl } from "@/lib/supabase/env";

export const LOGO_BUCKET = "logos";

/** Object paths the app writes: <workspace uuid>/<random uuid>.<ext>. */
export const LOGO_PATH =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp|gif|ico|svg)$/;

/** The public URL of a logo object, or null for no logo. */
export function logoUrl(path: string | null | undefined): string | null {
  if (!path || !LOGO_PATH.test(path)) return null;
  return `${supabaseUrl()}/storage/v1/object/public/${LOGO_BUCKET}/${path}`;
}
