import type { Metadata } from "next";
import Link from "next/link";
import { brand } from "@/brand/config";
import { appOrigin } from "@/brand/legal";
import { GUIDES } from "../help/_content/guides";
import { apiHref, DOCS, guideHref, mdHref } from "../help/docs-paths";
import { EXAMPLE_BASE } from "../help/api/_content";
import { DOCS_COPY, navOrder } from "../help/api/_nav";
import { GUIDES_INDEX } from "../help/api/_overview";
import { MarkdownActions } from "../help/api/DocsClient";
import { DocsShell } from "../help/api/DocsShell";
import styles from "../help/api/api.module.css";

// /docs: four ways in. The navigation beside it lists each page.

export function generateMetadata(): Metadata {
  const origin = appOrigin();
  return {
    title: { absolute: `${DOCS_COPY.docsTitle} | ${brand.name}` },
    description: DOCS_COPY.docsDescription,
    alternates: origin ? { canonical: `${origin}${DOCS}`, types: { "text/markdown": `${origin}${mdHref(DOCS)}` } } : { types: { "text/markdown": mdHref(DOCS) } },
    robots: { index: true, follow: true },
  };
}

export default function DocsIndexPage() {
  const base = appOrigin() ?? EXAMPLE_BASE;
  const guides = navOrder(base).filter((i) => i.kind === "guide").length;
  const action: Record<string, { href: string; label: string }> = {
    setup: { href: guideHref("set-up"), label: "Start setting up" },
    guides: { href: guideHref(GUIDES_INDEX.slug), label: guides === 1 ? "See the guide" : `See ${guides} guides` },
    api: { href: apiHref(), label: "Read the API reference" },
    agents: { href: apiHref("ai-agents"), label: "Connect an agent" },
  };
  const hasSetUp = GUIDES.some((g) => g.slug === "set-up");
  return (
    <DocsShell current={DOCS} base={base} mdPath={mdHref(DOCS)}>
      <article className={styles.content}>
        <header className={styles.pageHead}>
          <h1>
            {brand.name} {DOCS_COPY.docsTitle.toLowerCase()}
          </h1>
          <p className={styles.lead}>{DOCS_COPY.docsLead}</p>
          <MarkdownActions href={mdHref(DOCS)} />
        </header>
        <ul className={styles.entries}>
          {DOCS_COPY.entries
            .filter((e) => e.key !== "setup" || hasSetUp)
            .map((e) => (
              <li key={e.key}>
                <Link href={action[e.key].href} className={styles.entry}>
                  <span className={styles.entryTitle}>{e.title}</span>
                  <span className={styles.entryText}>{e.text}</span>
                  <span className={styles.entryAction}>{action[e.key].label}</span>
                </Link>
              </li>
            ))}
        </ul>
        <p className={styles.entryNote}>
          <Link href={guideHref("overview")}>What the time tracker does</Link> explains the product on one page. AI agents can start at <a href="/llms.txt">llms.txt</a>.
        </p>
      </article>
    </DocsShell>
  );
}
