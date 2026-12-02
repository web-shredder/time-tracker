import Link from "next/link";
import publicStyles from "../../_public/public.module.css";
import { Inline } from "../Inline";
import helpStyles from "../help.module.css";
import { API_PAGE_SLUGS, apiPages, type ApiPage, type Block } from "./_content";
import styles from "./api.module.css";

function BlockView({ block }: { block: Block }) {
  if (block.kind === "p") {
    return (
      <p>
        <Inline text={block.text} />
      </p>
    );
  }
  if (block.kind === "list") {
    return (
      <ul>
        {block.items.map((item) => (
          <li key={item}>
            <Inline text={item} />
          </li>
        ))}
      </ul>
    );
  }
  if (block.kind === "code") return <pre className={styles.code}>{block.text}</pre>;
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead>
          <tr>
            {block.head.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((row, i) => (
            <tr key={i}>
              {row.map((c, j) => (
                <td key={j}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The links between the API pages, in reading order. */
export function ApiNav({ base }: { base: string }) {
  const pages = apiPages(base);
  return (
    <nav aria-label="API pages" className={styles.nav}>
      <Link href="/help/api">Overview</Link>
      {API_PAGE_SLUGS.map((slug) => (
        <Link key={slug} href={`/help/api/${slug}`}>
          {pages.find((p) => p.slug === slug)?.title}
        </Link>
      ))}
    </nav>
  );
}

export function ApiDocView({ page, base }: { page: ApiPage; base: string }) {
  return (
    <article className={`${publicStyles.doc} ${helpStyles.guide}`}>
      <p className={helpStyles.crumb}>
        <Link href="/help">Help</Link> / <Link href="/help/api">API</Link>
      </p>
      <h1>{page.title}</h1>
      <p className={helpStyles.lead}>{page.description}</p>
      <ApiNav base={base} />
      {page.sections.map((s) => (
        <section key={s.id} className={helpStyles.section} aria-labelledby={s.id}>
          <h2 id={s.id}>{s.title}</h2>
          {s.blocks.map((b, i) => (
            <BlockView key={i} block={b} />
          ))}
        </section>
      ))}
    </article>
  );
}
