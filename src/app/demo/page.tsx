import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { brand } from "@/brand/config";
import { publicDemoOn } from "../_public/DemoLink";
import { LegalLinks } from "../_public/PublicFrame";
import { publicPageMetadata } from "../_public/share";
import { Brand, Credit } from "../sign-in/brand";
import { DemoStart } from "./DemoStart";
import styles from "../sign-in/entry.module.css";

export function generateMetadata(): Metadata {
  return publicPageMetadata({
    title: `${brand.name} demo`,
    description: `A read-only ${brand.name} workspace with sample clients, projects and time entries, open to anyone without an account.`,
    path: "/demo",
  });
}

/**
 * /demo, the public demo's own page (docs/setup/DEMO.md): a real page that link previews and search
 * engines can read. Its "Open the demo" button posts to /demo/start, where the proxy sets the demo
 * cookie and sends the visitor to the demo's Time screen (src/proxy.ts). In a person's browser with
 * JavaScript on, the page posts that form by itself right after it loads. Without a public demo this
 * is the app's not-found page.
 */
export default async function DemoPage() {
  if (!(await publicDemoOn())) notFound();
  return (
    <div className={styles.page}>
      <Link href="/" className={styles.brandLink}>
        <Brand />
      </Link>
      <main className={styles.main}>
        <div className={styles.intro}>
          <h1 className={styles.title}>Explore the demo</h1>
          <p className={styles.lede}>
            A read-only workspace of an invented agency, with a year of sample time entries, retainers and reports, open
            without an account.
          </p>
        </div>
        <DemoStart />
        <p className={styles.demo}>
          <Link href="/sign-in" className={styles.demoLink}>
            Sign in to track your own time
          </Link>
        </p>
      </main>
      <div className={styles.footer}>
        <LegalLinks className={styles.credit} docs />
        <Credit />
      </div>
    </div>
  );
}
