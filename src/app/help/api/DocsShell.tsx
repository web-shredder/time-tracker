import Link from "next/link";
import type { ReactNode } from "react";
import { brand } from "@/brand/config";
import { BrandLink, LegalLinks } from "../../_public/PublicFrame";
import { navGroups, neighbors, searchIndex } from "./_nav";
import { DocsNav, NavSheet } from "./DocsClient";
import styles from "./api.module.css";

/**
 * The frame of the docs at /docs: a glass top bar, the navigation with search (a sheet on phones),
 * the content column, previous and next links and the foot.
 */
export function DocsShell({
  current,
  base,
  endpoints = [],
  mdPath,
  children,
}: {
  /** The current page's address. */
  current: string;
  base: string;
  endpoints?: { id: string; method: string; title: string }[];
  /** The page's Markdown address, for the alternate link in the head. */
  mdPath: string;
  children: ReactNode;
}) {
  const groups = navGroups(base);
  const index = searchIndex(base);
  const { prev, next } = neighbors(current, base);
  const navProps = { groups, current, endpoints, index };
  return (
    <div className={styles.shell}>
      {/* React places these in the document head. */}
      <link rel="alternate" type="text/markdown" href={mdPath} />
      <link rel="service-desc" type="application/json" href="/api/v2/openapi.json" />
      <link rel="service-doc" type="text/html" href="/docs/api" />
      <a href="#docs-main" className={styles.skip}>
        Skip to content
      </a>
      <header className={`${styles.topBar} glass`}>
        <div className={styles.topInner}>
          <NavSheet {...navProps} />
          <BrandLink />
          <Link href="/docs" className={styles.topSection}>
            Docs
          </Link>
          <nav aria-label="Site" className={styles.topLinks}>
            <Link href="/docs/api" className={`${styles.topLink} ${styles.hideOnPhone}`}>
              API reference
            </Link>
            <a href="/api/v2/openapi.json" className={`${styles.topLink} ${styles.hideOnPhone}`}>
              OpenAPI
            </a>
            <Link href="/sign-in" className={`${styles.topLink} ${styles.signIn}`}>
              Sign in
            </Link>
          </nav>
        </div>
      </header>
      <div className={styles.frame}>
        <aside className={styles.sidebar}>
          <DocsNav {...navProps} />
        </aside>
        <main id="docs-main" className={styles.main} tabIndex={-1}>
          {children}
          {prev || next ? (
            <nav aria-label="Previous and next page" className={styles.content}>
              <div className={styles.pager}>
                {prev ? (
                  <Link href={prev.href} className={styles.pagerLink} data-dir="prev">
                    <span className={styles.pagerLabel}>Previous</span>
                    <span className={styles.pagerTitle}>{prev.title}</span>
                  </Link>
                ) : null}
                {next ? (
                  <Link href={next.href} className={styles.pagerLink} data-dir="next">
                    <span className={styles.pagerLabel}>Next</span>
                    <span className={styles.pagerTitle}>{next.title}</span>
                  </Link>
                ) : null}
              </div>
            </nav>
          ) : null}
          <footer className={styles.foot}>
            <div className={styles.footLinks}>
              <Link href="/">{brand.name}</Link>
              <a href="/llms.txt">llms.txt</a>
              <a href="/api/v2/openapi.json">OpenAPI document</a>
            </div>
            <LegalLinks />
          </footer>
        </main>
      </div>
    </div>
  );
}
