import Link from "next/link";
import { buttonClass } from "@/ui/Button";
import styles from "./demo.module.css";

/**
 * On every screen of the public demo. A visitor without an account gets Sign in; a signed-in
 * person gets the way back to their own workspace (their session was never touched).
 */
export function DemoBanner({ back }: { back: { name: string; href: string } | null }) {
  return (
    <div className={styles.banner} role="status">
      <p className={styles.text}>
        <span className={styles.strong}>Demo with sample data.</span> {back ? "Nothing you do here is saved." : "Sign in to track your own time."}
      </p>
      {back ? (
        <Link href={back.href} className={buttonClass("secondary", "sm")}>
          Back to {back.name}
        </Link>
      ) : (
        <Link href="/sign-in" className={buttonClass("primary", "sm")}>
          Sign in
        </Link>
      )}
    </div>
  );
}
