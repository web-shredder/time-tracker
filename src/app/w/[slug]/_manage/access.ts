import "server-only";
import { notFound } from "next/navigation";
import { requireMember, type Membership, type Role } from "@/lib/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { atLeast } from "@/server/act";

/** The caller's membership and client, or a 404 when their role may not see the page. */
export async function pageAccess(slug: string, min: Role) {
  const m: Membership = await requireMember(slug);
  if (!atLeast(m.role, min)) notFound();
  return { m, db: await createServerSupabase() };
}

export function readFailed(what: string, message: string): never {
  throw new Error(`Could not read ${what}: ${message}`);
}
