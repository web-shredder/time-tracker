import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { brand } from "@/brand/config";
import { passwordSignInAllowed } from "@/lib/auth/password-sign-in";
import { safeNext } from "@/lib/safe-next";
import { getSession } from "@/lib/session";
import { DemoLink } from "../_public/DemoLink";
import { LegalLinks } from "../_public/PublicFrame";
import { publicPageMetadata } from "../_public/share";
import { Brand, Credit } from "./brand";
import { GoogleButton } from "./google-button";
import { PasswordForm } from "./password-form";
import styles from "./entry.module.css";

export function generateMetadata(): Metadata {
  return publicPageMetadata({
    title: `Sign in | ${brand.name}`,
    shareTitle: `Sign in to ${brand.name}`,
    description: `The page where people with an account sign in to ${brand.name}.`,
    path: "/sign-in",
    // Reachable by anyone, but not a page for search results.
    index: false,
  });
}

// Reads the session and the query string, so the page renders per request.
export const instant = false;

const ERRORS: Record<string, string> = {
  callback: "Sign-in did not finish. Try again.",
  denied: "Google sign-in was canceled.",
};

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function SignInPage({ searchParams }: Props) {
  const params = await searchParams;
  const next = safeNext(typeof params.next === "string" ? params.next : null);
  const errorKey = typeof params.error === "string" ? params.error : null;
  const notice =
    params.reauth === "1"
      ? "Sign in again to confirm the deletion. You return to the page you were on."
      : params.account === "scheduled"
        ? "Your account is scheduled for deletion in 7 days. Sign in before then to cancel it."
        : params.account === "deleted"
          ? "Your account is deleted."
          : null;

  const session = await getSession();
  if (session) {
    const first = session.memberships[0];
    redirect(first ? (next ?? `/w/${first.slug}/time`) : "/start");
  }

  return (
    <div className={styles.page}>
      <Brand />
      <main className={styles.main}>
        <div className={styles.intro}>
          <h1 className={styles.title}>Sign in</h1>
          <p className={styles.lede}>Log hours to clients and projects, one week at a time.</p>
        </div>
        {notice ? (
          <p role="status" className={styles.alert}>
            {notice}
          </p>
        ) : null}
        {errorKey ? (
          <p role="alert" className={styles.alert}>
            {ERRORS[errorKey] ?? ERRORS.callback}
          </p>
        ) : null}
        <div className={styles.card}>
          <GoogleButton next={next} />
          {passwordSignInAllowed() ? <PasswordForm next={next} /> : null}
        </div>
        <p className={styles.demo}>
          <DemoLink className={styles.demoLink} />
        </p>
      </main>
      <div className={styles.footer}>
        <LegalLinks className={styles.credit} docs />
        <Credit />
      </div>
    </div>
  );
}
