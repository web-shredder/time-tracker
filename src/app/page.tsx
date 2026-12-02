import type { Metadata } from "next";
import Link from "next/link";
import { brand } from "@/brand/config";
import { appOrigin, modelProvider, operator } from "@/brand/legal";
import { buttonClass } from "@/ui/Button";
import { DemoLink } from "./_public/DemoLink";
import { PublicFrame } from "./_public/PublicFrame";
import styles from "./_public/public.module.css";

const DESCRIPTION = `${brand.name} records the hours a team spends on client projects and compares them with each client's retainer, fee and contract.`;

export function generateMetadata(): Metadata {
  const origin = appOrigin();
  return {
    title: { absolute: brand.name },
    description: DESCRIPTION,
    alternates: origin ? { canonical: `${origin}/` } : undefined,
    robots: { index: true, follow: true },
  };
}

/**
 * The public home page, static. The proxy sends a signed-in person on through /sign-in to their
 * first workspace, or to /start without one (src/proxy.ts).
 */
export default function Home() {
  const op = operator();
  return (
    <PublicFrame>
      <main className={styles.home}>
        <div className={styles.intro}>
          <h1 className={styles.title}>Time tracking for an agency team</h1>
          <p className={styles.lede}>
            {brand.name} records the hours a team spends on client projects, and shows how those hours compare with each
            client&apos;s retainer, fee and contract. People join a workspace when its owner invites them, or create a new
            workspace after signing in with Google.
          </p>
        </div>

        <dl className={styles.features} aria-label="What it covers">
          <div className={styles.feature}>
            <dt>Time entries and a timer</dt>
            <dd>Log time on a week calendar, in a quick entry row or with a timer, against a client, project and task.</dd>
          </div>
          <div className={styles.feature}>
            <dt>Retainers and reports</dt>
            <dd>Monthly hours and fees for each retainer, billed amounts, and reports by client, project, person and team.</dd>
          </div>
          <div className={styles.feature}>
            <dt>Contracts and notices</dt>
            <dd>Contract end dates and notice deadlines, with reminders in the app and by email.</dd>
          </div>
          <div className={styles.feature}>
            <dt>Google Calendar suggestions, optional</dt>
            <dd>
              Can read your calendar events to suggest time entries, only if you connect it. Access is read-only, and your
              events are visible only to you.
            </dd>
          </div>
          <div className={styles.feature}>
            <dt>Assistant</dt>
            <dd>
              Answers questions about your workspace&apos;s hours and logs time from a sentence. What you ask is sent to{" "}
              {modelProvider()} to write the answer.
            </dd>
          </div>
        </dl>

        <div className={styles.actions}>
          <Link href="/sign-in" className={`${buttonClass("primary")} ${styles.signIn}`}>
            Sign in
          </Link>
          <DemoLink className={`${buttonClass("secondary")} ${styles.signIn}`} />
          <Link href="/privacy" className={styles.textLink}>
            How we handle your data
          </Link>
          {op.sourceUrl ? (
            <a href={op.sourceUrl} className={styles.textLink}>
              Open source
            </a>
          ) : null}
        </div>
      </main>
    </PublicFrame>
  );
}
