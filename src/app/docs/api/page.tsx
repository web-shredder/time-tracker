import type { Metadata } from "next";
import Link from "next/link";
import { brand } from "@/brand/config";
import { appOrigin } from "@/brand/legal";
import { apiHref, mdHref } from "../../help/docs-paths";
import { agentPrompt, EXAMPLE_BASE, exampleResponse } from "../../help/api/_content";
import { DOCS_COPY, navGroups, routesOn } from "../../help/api/_nav";
import { CodeTabs, CopyButton, MarkdownActions } from "../../help/api/DocsClient";
import { Breakable, CodeBlock, DocText } from "../../help/api/DocParts";
import { DocsShell } from "../../help/api/DocsShell";
import { Highlight } from "../../help/api/highlight";
import { LANGS, samplesFor } from "../../help/api/samples";
import styles from "../../help/api/api.module.css";

export function generateMetadata(): Metadata {
  const origin = appOrigin();
  return {
    title: { absolute: `${DOCS_COPY.indexTitle} | ${brand.name} API` },
    description: DOCS_COPY.apiDescription,
    alternates: origin
      ? { canonical: `${origin}${apiHref()}`, types: { "text/markdown": `${origin}${mdHref(apiHref())}` } }
      : { types: { "text/markdown": mdHref(apiHref()) } },
    robots: { index: true, follow: true },
  };
}

export default function ApiIndexPage() {
  const base = appOrigin() ?? EXAMPLE_BASE;
  const me = routesOn("users").find((r) => r.path === "/v2/users/me")!;
  const samples = samplesFor(me, base);
  const response = exampleResponse(me, base) ?? "{}";
  const groups = navGroups(base);
  const prompt = agentPrompt(base);
  const counts = (slug: string | null) => (slug ? routesOn(slug).length : 0);
  return (
    <DocsShell current={apiHref()} base={base} mdPath={mdHref(apiHref())}>
      <article className={styles.content}>
        <header className={styles.pageHead}>
          <p className={styles.crumb}>
            <Link href="/docs">Docs</Link> / API reference
          </p>
          <h1>{DOCS_COPY.indexTitle}</h1>
          {DOCS_COPY.indexLead.map((t) => (
            <p key={t} className={styles.lead}>
              <DocText text={t} />
            </p>
          ))}
          <MarkdownActions href={mdHref(apiHref())} />
        </header>

        <dl className={styles.facts}>
          <div className={styles.fact}>
            <dt>{DOCS_COPY.baseUrl}</dt>
            <dd className={styles.factValue}>
              <Breakable text={`${base}/api/v2`} />
            </dd>
            <CopyButton text={`${base}/api/v2`} what="base URL" />
          </div>
          <div className={styles.fact}>
            <dt>{DOCS_COPY.accountId}</dt>
            <dd className={styles.factText}>
              <DocText text={DOCS_COPY.accountIdText} />
            </dd>
            <span />
          </div>
          <div className={styles.fact}>
            <dt>{DOCS_COPY.openApi}</dt>
            <dd className={styles.factValue}>
              <a href="/api/v2/openapi.json">
                <Breakable text={`${base}/api/v2/openapi.json`} />
              </a>
            </dd>
            <CopyButton text={`${base}/api/v2/openapi.json`} what="OpenAPI address" />
          </div>
          <div className={styles.fact}>
            <dt>{DOCS_COPY.llms}</dt>
            <dd className={styles.factValue}>
              <a href="/llms.txt">
                <Breakable text={`${base}/llms.txt`} />
              </a>
            </dd>
            <CopyButton text={`${base}/llms.txt`} what="llms.txt address" />
          </div>
          <div className={styles.fact}>
            <dt>{DOCS_COPY.fromHarvest}</dt>
            <dd className={styles.factText}>
              <DocText text={DOCS_COPY.fromHarvestText} />
            </dd>
            <span />
          </div>
        </dl>

        <section className={styles.indexSection} aria-labelledby="quick-start">
          <h2 id="quick-start">{DOCS_COPY.quickStartTitle}</h2>
          <div className={styles.quickGrid}>
            <ol className={styles.steps}>
              {DOCS_COPY.steps.map((s) => (
                <li key={s.title} className={styles.step}>
                  <div className={styles.stepBody}>
                    <h3>{s.title}</h3>
                    <p>
                      <DocText text={s.text} />
                    </p>
                  </div>
                </li>
              ))}
            </ol>
            <div className={styles.quickCode}>
              <CodeTabs
                title="First request"
                tabs={LANGS.map((l) => ({
                  id: l.id,
                  label: l.label,
                  code: samples[l.id],
                  body: (
                    <pre className={styles.pre} tabIndex={0} aria-label={`${l.label} code`}>
                      <code>
                        <Highlight code={samples[l.id]} lang={l.highlight} />
                      </code>
                    </pre>
                  ),
                }))}
              />
              <CodeBlock code={response} lang="json" label="Response" status={me.status} tall />
            </div>
          </div>
        </section>

        <section className={styles.indexSection} aria-labelledby="agents">
          <h2 id="agents">{DOCS_COPY.agentTitle}</h2>
          <p>
            <DocText text={DOCS_COPY.agentText} />
          </p>
          <div className={styles.prompt}>
            <CodeBlock code={prompt} lang="text" label="Prompt" />
          </div>
        </section>

        {groups.filter((g) => g.items.some((i) => i.kind === "api")).map((g) => (
          <section key={g.label} className={styles.indexSection} aria-labelledby={`group-${g.label.toLowerCase().replace(/\W+/g, "-")}`}>
            <h2 id={`group-${g.label.toLowerCase().replace(/\W+/g, "-")}`}>{g.label}</h2>
            <ul className={styles.cards}>
              {g.items
                .filter((i) => i.href !== apiHref())
                .map((i) => (
                  <li key={i.href}>
                    <Link href={i.href} className={styles.card}>
                      <span className={styles.cardTitle}>{i.title}</span>
                      <span className={styles.cardText}>{i.description}</span>
                      {counts(i.slug) ? <span className={styles.cardMeta}>{counts(i.slug) === 1 ? "1 endpoint" : `${counts(i.slug)} endpoints`}</span> : null}
                    </Link>
                  </li>
                ))}
            </ul>
          </section>
        ))}
      </article>
    </DocsShell>
  );
}
