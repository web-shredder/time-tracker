import Link from "next/link";
import type { ReactNode } from "react";
import { brand } from "@/brand/config";
import { DemoLink } from "./DemoLink";
import styles from "./public.module.css";

/** The product name with its mark, linking to the public home page. */
export function BrandLink() {
  return (
    <Link href="/" className={styles.brand}>
      <span className={styles.mark} aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={brand.markUrl} alt="" width={20} height={20} />
      </span>
      {brand.name}
    </Link>
  );
}

/** Privacy and Terms links, for the foot of public pages and the sign-in page; with docs, Docs first. */
export function LegalLinks({ className, docs = false }: { className?: string; docs?: boolean }) {
  return (
    <nav aria-label={docs ? "Docs and legal" : "Legal"} className={[styles.legalLinks, className ?? ""].filter(Boolean).join(" ")}>
      {docs ? <Link href="/docs">Docs</Link> : null}
      <Link href="/privacy">Privacy</Link>
      <Link href="/terms">Terms</Link>
    </nav>
  );
}

/** The frame of the home, privacy and terms pages: name at the top, links at the foot. */
export function PublicFrame({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? styles.page : `${styles.page} ${styles.ground}`}>
      <header className={styles.header}>
        <BrandLink />
        {/* The home page has its own Sign in button. */}
        {wide ? (
          <span className={styles.headerLinks}>
            <DemoLink className={styles.headerLink} />
            <Link href="/sign-in" className={styles.headerLink}>
              Sign in
            </Link>
          </span>
        ) : null}
      </header>
      {children}
      <footer className={styles.footer}>
        <LegalLinks />
        {brand.credit ? (
          <a className={styles.credit} href={brand.credit.url}>
            {brand.credit.label}
          </a>
        ) : null}
      </footer>
    </div>
  );
}
