import Link from "next/link";
import { HELP_IMAGES } from "../_content/images";
import type { Guide, HelpImage, Section } from "../_content/types";
import { mdHref } from "../docs-paths";
import { DOCS_COPY } from "./_nav";
import { MarkdownActions, OnThisPage, ZoomShot } from "./DocsClient";
import { DocText, Heading } from "./DocParts";
import styles from "./api.module.css";

// A help guide in the docs frame: the same head, "On this page" rail and foot as the API pages, with
// numbered steps and framed screenshots in the content column.

const BEFORE_ID = "before-you-start";
const TROUBLE_ID = "if-something-goes-wrong";

/** A screenshot at half its pixel size (they are taken at 2x), framed, captioned and zoomable. */
function Shot({ image }: { image: HelpImage }) {
  const size = HELP_IMAGES[image.src];
  if (!size) return null;
  return (
    <figure className={styles.shotFigure}>
      {/* The caption describes the screenshot, so the image itself has an empty alt. */}
      <ZoomShot src={`/help/${image.src}`} width={size.width / 2} height={size.height / 2} alt="" label={DOCS_COPY.enlarge} />
      <figcaption className={styles.shotCaption}>{image.alt}</figcaption>
    </figure>
  );
}

function Paragraphs({ items }: { items?: string[] }) {
  return (
    <>
      {(items ?? []).map((p) =>
        p.startsWith("Note:") ? (
          <div key={p} className={styles.callout}>
            <p>
              <DocText text={p} />
            </p>
          </div>
        ) : (
          <p key={p}>
            <DocText text={p} />
          </p>
        ),
      )}
    </>
  );
}

function SectionView({ section }: { section: Section }) {
  return (
    <section id={section.id} className={styles.section} aria-labelledby={`${section.id}-title`}>
      <Heading id={section.id} title={section.title} />
      <Paragraphs items={section.before} />
      {section.terms?.length ? (
        <dl className={styles.terms}>
          {section.terms.map((t) => (
            <div key={t.term} className={styles.term}>
              <dt>{t.term}</dt>
              <dd>
                <DocText text={t.text} />
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {section.columns?.length ? (
        <div className={styles.columns}>
          {section.columns.map((c) => (
            <div key={c.title} className={styles.column}>
              <h3 className={styles.h3}>{c.title}</h3>
              <ul>
                {c.items.map((i) => (
                  <li key={i}>
                    <DocText text={i} />
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : null}
      {section.steps?.length ? (
        <ol className={styles.guideSteps}>
          {section.steps.map((st, i) => (
            <li key={i} className={styles.guideStep}>
              <p>
                <DocText text={st.do} />
              </p>
              {st.see ? (
                <p className={styles.see}>
                  <DocText text={st.see} />
                </p>
              ) : null}
              {st.image ? <Shot image={st.image} /> : null}
            </li>
          ))}
        </ol>
      ) : null}
      <Paragraphs items={section.after} />
    </section>
  );
}

export function GuideDocView({ guide, group, href }: { guide: Guide; group: string; href: string }) {
  const toc = [
    ...(guide.before.length ? [{ id: BEFORE_ID, title: DOCS_COPY.beforeYouStart }] : []),
    ...guide.sections.map((s) => ({ id: s.id, title: s.title })),
    ...(guide.trouble.length ? [{ id: TROUBLE_ID, title: DOCS_COPY.trouble }] : []),
  ];
  return (
    <article className={styles.content}>
      <header className={styles.pageHead}>
        <p className={styles.crumb}>
          <Link href="/docs">Docs</Link> / {group}
        </p>
        <h1>{guide.title}</h1>
        <p className={styles.lead}>{guide.description}</p>
        <MarkdownActions href={mdHref(href)} />
      </header>
      <div className={styles.topicGrid}>
        <div className={styles.prose}>
          <p className={styles.guideLead}>
            <DocText text={guide.lead} />
          </p>
          {guide.before.length ? (
            <section id={BEFORE_ID} className={styles.section} aria-labelledby={`${BEFORE_ID}-title`}>
              <Heading id={BEFORE_ID} title={DOCS_COPY.beforeYouStart} />
              <ul className={styles.checklist}>
                {guide.before.map((b) => (
                  <li key={b}>
                    <DocText text={b} />
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {guide.sections.map((s) => (
            <SectionView key={s.id} section={s} />
          ))}
          {guide.trouble.length ? (
            <section id={TROUBLE_ID} className={styles.section} aria-labelledby={`${TROUBLE_ID}-title`}>
              <Heading id={TROUBLE_ID} title={DOCS_COPY.trouble} />
              <dl className={styles.terms}>
                {guide.trouble.map((t) => (
                  <div key={t.problem} className={styles.term}>
                    <dt>
                      <DocText text={t.problem} />
                    </dt>
                    <dd>
                      <DocText text={t.fix} />
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ) : null}
        </div>
        {toc.length > 1 ? (
          <aside className={styles.rail}>
            <OnThisPage items={toc} title={DOCS_COPY.onThisPage} />
          </aside>
        ) : null}
      </div>
    </article>
  );
}
