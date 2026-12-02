import type { Metadata } from "next";
import Link from "next/link";
import { brand } from "@/brand/config";
import { appOrigin } from "@/brand/legal";
import publicStyles from "../_public/public.module.css";
import { PublicFrame } from "../_public/PublicFrame";
import { GUIDES, helpHref } from "./_content/guides";
import styles from "./help.module.css";

export function generateMetadata(): Metadata {
  const origin = appOrigin();
  return {
    title: { absolute: `Help | ${brand.name}` },
    description: `Step-by-step guides with screenshots for ${brand.name}: ${GUIDES.map((g) => g.title.toLowerCase()).join(", ")}.`,
    alternates: origin ? { canonical: `${origin}/help` } : undefined,
    robots: { index: true, follow: true },
  };
}

export default function HelpPage() {
  return (
    <PublicFrame wide>
      <main className={`${publicStyles.doc} ${styles.guide}`}>
        <h1>Help</h1>
        <ul className={styles.index}>
          {GUIDES.map((g) => (
            <li key={g.slug}>
              <Link href={helpHref(g.slug)} className={styles.indexTitle}>
                {g.title}
              </Link>
              <p className={styles.indexText}>{g.description}</p>
            </li>
          ))}
          <li>
            <Link href="/help/api" className={styles.indexTitle}>
              API
            </Link>
            <p className={styles.indexText}>Read and write time, projects and clients from your own scripts. Tools built for the Harvest API work with it.</p>
          </li>
        </ul>
      </main>
    </PublicFrame>
  );
}
