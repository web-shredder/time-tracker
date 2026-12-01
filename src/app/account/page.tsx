import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { createServerSupabase } from "@/lib/supabase/server";
import type { AccountPlan } from "@/server/deletion/types";
import { Brand } from "../sign-in/brand";
import styles from "../sign-in/entry.module.css";
import { AccountPending } from "./AccountPending";

export const metadata: Metadata = { title: "Account deletion" };

// Reads the session, so the page renders per request.
export const instant = false;

/** Where a person whose account is scheduled for deletion lands after signing in: cancel, or delete now. */
export default async function AccountPage() {
  const session = await getSession();
  if (!session) redirect("/sign-in?next=/account");
  if (!session.accountDeletionDueAt) redirect(session.memberships[0] ? `/w/${session.memberships[0].slug}/time` : "/start");
  const db = await createServerSupabase();
  const { data } = await db.rpc("account_deletion_plan");
  const plan = (data as AccountPlan | null)?.workspaces ?? [];

  return (
    <div className={styles.page}>
      <Brand />
      <main className={styles.main}>
        <AccountPending email={session.email} dueAt={session.accountDeletionDueAt} workspaces={plan} />
      </main>
    </div>
  );
}
