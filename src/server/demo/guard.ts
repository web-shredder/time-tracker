import "server-only";
import { DEMO_READ_ONLY, isDemoRequest } from "@/lib/demo/request";

/**
 * The refusal for an action that would write with the secret key, upload a file, send an email or
 * reach another service, on a request for the public demo; null otherwise. The database refuses
 * the demo's own writes (migration 0057); these actions are checked here first because they act
 * through the secret key or outside the database.
 */
export async function refuseDemo(): Promise<{ ok: false; error: string } | null> {
  return (await isDemoRequest()) ? { ok: false, error: DEMO_READ_ONLY } : null;
}

/** Throws on a request for the public demo: for the server functions under those actions. */
export async function assertNotDemo(): Promise<void> {
  if (await isDemoRequest()) throw new Error(DEMO_READ_ONLY);
}
