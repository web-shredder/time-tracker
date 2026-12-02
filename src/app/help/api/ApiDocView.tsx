import Link from "next/link";
import { apiHref, mdHref } from "../docs-paths";
import { objectsOn, type ApiPage } from "./_content";
import { DOCS_COPY, endpointId, routesOn } from "./_nav";
import { MarkdownActions, OnThisPage } from "./DocsClient";
import { BlockView, CodeBlock, DocText, EndpointSection, FieldTable, Heading, MethodBadge, PathText } from "./DocParts";
import { differingRoutes } from "./markdown";
import styles from "./api.module.css";

function PageHead({ page, group }: { page: ApiPage; group: string }) {
  return (
    <header className={styles.pageHead}>
      <p className={styles.crumb}>
        <Link href="/docs">Docs</Link> / {group}
      </p>
      <h1>{page.title}</h1>
      <p className={styles.lead}>{page.description}</p>
      <MarkdownActions href={mdHref(page.slug === "overview" ? "/docs/overview" : apiHref(page.slug))} />
    </header>
  );
}

/** "Moving from Harvest": each endpoint that works with differences, generated from the route table. */
function DifferencesTable() {
  const routes = differingRoutes();
  return (
    <section id="endpoint-differences" className={styles.section} aria-labelledby="endpoint-differences-title">
      <Heading id="endpoint-differences" title={DOCS_COPY.differencesTitle} />
      <p>{DOCS_COPY.differencesText}</p>
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <caption className={styles.srOnly}>{DOCS_COPY.differencesTitle}</caption>
          <thead>
            <tr>
              <th scope="col">Endpoint</th>
              <th scope="col">What differs</th>
            </tr>
          </thead>
          <tbody>
            {routes.map((r) => (
              <tr key={`${r.method} ${r.path}`}>
                <th scope="row" className={styles.rowHead}>
                  <Link href={`${apiHref(r.page)}#${endpointId(r)}`} className={styles.diffLink}>
                    <MethodBadge method={r.method} />
                    <code className={styles.name}>
                      <PathText path={`/api${r.path}`} />
                    </code>
                  </Link>
                </th>
                <td className={styles.diffText}>
                  <DocText text={r.notes!.join(" ")} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function TopicPage({ page }: { page: ApiPage }) {
  const extra = page.slug === "moving-from-harvest" ? [{ id: "endpoint-differences", title: DOCS_COPY.differencesTitle }] : [];
  const toc = [...page.sections.map((s) => ({ id: s.id, title: s.title })), ...extra];
  return (
    <div className={styles.topicGrid}>
      <div className={styles.prose}>
        {page.sections.map((s) => (
          <section key={s.id} id={s.id} className={styles.section} aria-labelledby={`${s.id}-title`}>
            <Heading id={s.id} title={s.title} />
            {s.blocks.map((b, i) => (
              <BlockView key={i} block={b} label={s.id === "prompt" ? "Prompt" : undefined} />
            ))}
          </section>
        ))}
        {extra.length ? <DifferencesTable /> : null}
      </div>
      {toc.length > 1 ? (
        <aside className={styles.rail}>
          <OnThisPage items={toc} title={DOCS_COPY.onThisPage} />
        </aside>
      ) : null}
    </div>
  );
}

function ObjectPage({ page, base }: { page: ApiPage; base: string }) {
  const routes = routesOn(page.slug);
  const objects = objectsOn(page.slug);
  const shown = new Set<string>(objects);
  const about = page.sections.find((s) => s.id === "about");
  // Sections the content adds besides about, endpoints and objects still render, as prose.
  const known = new Set(["about", ...routes.map(endpointId), ...objects.map((o) => `object-${o.replace(/_/g, "-")}`)]);
  const other = page.sections.filter((s) => !known.has(s.id));
  return (
    <>
      <div className={styles.aboutGrid}>
        <div className={styles.prose}>{about?.blocks.map((b, i) => <BlockView key={i} block={b} />)}</div>
        <nav className={styles.endpointList} aria-label={DOCS_COPY.endpoints}>
          <p className={styles.endpointListHead}>{DOCS_COPY.endpoints}</p>
          <ul>
            {routes.map((r) => (
              <li key={endpointId(r)}>
                <a href={`#${endpointId(r)}`}>
                  <MethodBadge method={r.method} />
                  <code>
                    <PathText path={`/api${r.path}`} />
                  </code>
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </div>
      {routes.map((r) => (
        <EndpointSection key={endpointId(r)} route={r} id={endpointId(r)} base={base} objects={shown} />
      ))}
      {other.map((s) => (
        <section key={s.id} id={s.id} className={styles.objectSection} aria-labelledby={`${s.id}-title`}>
          <Heading id={s.id} title={s.title} />
          {s.blocks.map((b, i) => (
            <BlockView key={i} block={b} />
          ))}
        </section>
      ))}
      {objects.map((name) => {
        const id = `object-${name.replace(/_/g, "-")}`;
        return (
          <section key={id} id={id} className={styles.objectSection} aria-labelledby={`${id}-title`}>
            <Heading id={id} title={`The ${name.replace(/_/g, " ")} object`} />
            <FieldTable name={name} objects={shown} />
          </section>
        );
      })}
    </>
  );
}

export function ApiDocView({ page, base, group }: { page: ApiPage; base: string; group?: string }) {
  return (
    <article className={styles.content} data-kind={page.routes ? "object" : "topic"}>
      <PageHead page={page} group={group ?? "API reference"} />
      {page.routes ? <ObjectPage page={page} base={base} /> : <TopicPage page={page} />}
    </article>
  );
}

export { CodeBlock };
