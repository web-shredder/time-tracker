import Link from "next/link";
import { cacheLife } from "next/cache";
import { Suspense } from "react";
import { supabasePublishableKey, supabaseUrl } from "@/lib/supabase/env";

/**
 * True when a workspace is the public demo (migration 0057), checked at most every few hours: the
 * public pages link to /demo only then, so an installation without a demo never links to a
 * not-found page.
 */
export async function publicDemoOn(): Promise<boolean> {
  "use cache";
  cacheLife("hours");
  try {
    const res = await fetch(`${supabaseUrl()}/rest/v1/rpc/public_demo_slug`, {
      method: "POST",
      headers: { apikey: supabasePublishableKey(), "Content-Type": "application/json" },
      body: "{}",
    });
    if (!res.ok) return false;
    return typeof (await res.json()) === "string";
  } catch {
    return false;
  }
}

/** "Explore the demo", linking to /demo, when the installation has a public demo; nothing while it is checked. */
export function DemoLink(props: { className?: string; label?: string }) {
  return (
    <Suspense fallback={null}>
      <DemoLinkInner {...props} />
    </Suspense>
  );
}

async function DemoLinkInner({ className, label = "Explore the demo" }: { className?: string; label?: string }) {
  if (!(await publicDemoOn())) return null;
  return (
    <Link href="/demo" className={className} prefetch={false}>
      {label}
    </Link>
  );
}
