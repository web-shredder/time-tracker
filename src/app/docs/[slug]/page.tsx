import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { brand } from "@/brand/config";
import { appOrigin } from "@/brand/legal";
import { GUIDES } from "../../help/_content/guides";
import { guideHref, mdHref } from "../../help/docs-paths";
import { EXAMPLE_BASE } from "../../help/api/_content";
import { DOCS_COPY, groupOf, navOrder } from "../../help/api/_nav";
import { GUIDES_INDEX, OVERVIEW } from "../../help/api/_overview";
import { ApiDocView } from "../../help/api/ApiDocView";
import { MarkdownActions } from "../../help/api/DocsClient";
import { DocsShell } from "../../help/api/DocsShell";
import { GuideDocView } from "../../help/api/GuideDocView";
import styles from "../../help/api/api.module.css";

// The docs pages outside the API reference: the overview, the list of guides and one page per guide
// in the guides registry, so a guide added there gets a page here.

function pageOf(slug: string): { title: string; description: string } | null {
  if (slug === OVERVIEW.slug) return OVERVIEW;
  if (slug === GUIDES_INDEX.slug) return GUIDES_INDEX;
  return GUIDES.find((g) => g.slug === slug) ?? null;
}

export function generateStaticParams() {
  return [OVERVIEW.slug, GUIDES_INDEX.slug, ...GUIDES.map((g) => g.slug)].map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const page = pageOf(slug);
  if (!page) return {};
  const origin = appOrigin();
  const path = guideHref(slug);
  return {
    title: { absolute: `${page.title} | ${brand.name} docs` },
    description: page.description,
    alternates: origin ? { canonical: `${origin}${path}`, types: { "text/markdown": `${origin}${mdHref(path)}` } } : { types: { "text/markdown": mdHref(path) } },
    robots: { index: true, follow: true },
  };
}

export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const base = appOrigin() ?? EXAMPLE_BASE;
  const href = guideHref(slug);
  if (slug === OVERVIEW.slug) {
    return (
      <DocsShell current={href} base={base} mdPath={mdHref(href)}>
        <ApiDocView page={OVERVIEW} base={base} group={groupOf(href, base) ?? undefined} />
      </DocsShell>
    );
  }
  if (slug === GUIDES_INDEX.slug) {
    const guides = navOrder(base).filter((i) => i.kind === "guide");
    return (
      <DocsShell current={href} base={base} mdPath={mdHref(href)}>
        <article className={styles.content}>
          <header className={styles.pageHead}>
            <p className={styles.crumb}>
              <Link href="/docs">Docs</Link> / {DOCS_COPY.guidesTitle}
            </p>
            <h1>{GUIDES_INDEX.title}</h1>
            <p className={styles.lead}>{GUIDES_INDEX.description}</p>
            <MarkdownActions href={mdHref(href)} />
          </header>
          <ul className={styles.cards}>
            {guides.map((g) => (
              <li key={g.href}>
                <Link href={g.href} className={styles.card}>
                  <span className={styles.cardTitle}>{g.title}</span>
                  <span className={styles.cardText}>{g.description}</span>
                </Link>
              </li>
            ))}
          </ul>
        </article>
      </DocsShell>
    );
  }
  const guide = GUIDES.find((g) => g.slug === slug);
  if (!guide) notFound();
  return (
    <DocsShell current={href} base={base} mdPath={mdHref(href)}>
      <GuideDocView guide={guide} group={groupOf(href, base) ?? DOCS_COPY.guidesTitle} href={href} />
    </DocsShell>
  );
}
