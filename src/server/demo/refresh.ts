import "server-only";
import { DEMO_SLUG } from "@/domain/demo/sample";
import { createServiceSupabase } from "@/lib/supabase/service";
import { seedDemo, type DemoSeedResult } from "./seed";
import { demoAccessToken, demoIdentity, forgetDemoSession } from "./session";

/**
 * The daily refresh of the public demo (/api/cron/demo): reseeds the "demo" workspace so its year
 * of work ends today, then signs the demo identity out of every session but the one this instance
 * holds, so sessions do not pile up. Does nothing while the public demo is off, or when the public
 * demo is a workspace other than "demo" (an installation's own sample data, which it keeps).
 */
export async function refreshDemo(): Promise<{ refreshed: false } | ({ refreshed: true } & DemoSeedResult)> {
  const identity = await demoIdentity(0);
  if (!identity || identity.slug !== DEMO_SLUG) return { refreshed: false };
  const db = createServiceSupabase();
  const result = await seedDemo(db);
  forgetDemoSession();
  const token = await demoAccessToken();
  if (token) {
    const { error } = await db.auth.admin.signOut(token, "others");
    if (error) console.error("Demo refresh: could not end the older sessions", error.message);
  }
  return { refreshed: true, ...result };
}
