import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { Button } from "@/ui/Button";
import { Brand } from "../sign-in/brand";
import styles from "../sign-in/entry.module.css";
import { StartForm } from "./start-form";

export const metadata: Metadata = { title: "Create a workspace" };

// Reads the session, so the page renders per request.
export const instant = false;

export default async function StartPage() {
  const session = await getSession();
  if (!session) redirect("/sign-in?next=/start");

  return (
    <div className={styles.page}>
      <Brand />
      <main className={styles.main}>
        <div className={styles.intro}>
          <h1 className={styles.title}>Create a workspace</h1>
          <p className={styles.lede}>A workspace holds one agency&apos;s clients, projects and team.</p>
        </div>
        <div className={styles.card}>
          <StartForm />
        </div>
        {session.memberships.length > 0 ? (
          <section className={styles.section} aria-labelledby="your-workspaces">
            <h2 id="your-workspaces" className={styles.sectionTitle}>
              Your workspaces
            </h2>
            <ul className={styles.list}>
              {session.memberships.map((m) => (
                <li key={m.workspaceId}>
                  <Link href={`/w/${m.slug}/time`} className={styles.listLink}>
                    {m.name}
                    <span className={styles.slug}>/w/{m.slug}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <div className={styles.footer}>
          <span>Signed in as {session.email}</span>
          <form action="/auth/sign-out" method="post">
            <Button type="submit" variant="quiet" size="sm">
              Sign out
            </Button>
          </form>
        </div>
      </main>
    </div>
  );
}
