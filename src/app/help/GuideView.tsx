import Link from "next/link";
import publicStyles from "../_public/public.module.css";
import { HELP_IMAGES } from "./_content/images";
import { GUIDES, helpHref } from "./_content/guides";
import type { Guide, HelpImage, Section } from "./_content/types";
import { Inline } from "./Inline";
import styles from "./help.module.css";

const TROUBLE_ID = "if-something-goes-wrong";

/** A screenshot at half its pixel size: they are taken at 2x. */
function Shot({ image }: { image: HelpImage }) {
  const size = HELP_IMAGES[image.src];
  if (!size) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- fixed-size screenshots, served as they are
    <img
      className={styles.shot}
      src={`/help/${image.src}`}
      alt={image.alt}
      width={size.width / 2}
      height={size.height / 2}
      loading="lazy"
      decoding="async"
    />
  );
}

function Paragraphs({ items }: { items?: string[] }) {
  if (!items?.length) return null;
  return (
    <>
      {items.map((p) => (
        <p key={p}>
          <Inline text={p} />
        </p>
      ))}
    </>
  );
}

function SectionView({ section }: { section: Section }) {
  return (
    <section className={styles.section} aria-labelledby={section.id}>
      <h2 id={section.id}>{section.title}</h2>
      <Paragraphs items={section.before} />
      {section.terms?.length ? (
        <dl className={styles.terms}>
          {section.terms.map((t) => (
            <div key={t.term} className={styles.term}>
              <dt>{t.term}</dt>
              <dd>
                <Inline text={t.text} />
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {section.columns?.length ? (
        <div className={styles.columns}>
          {section.columns.map((c) => (
            <div key={c.title}>
              <h3>{c.title}</h3>
              <ul>
                {c.items.map((item) => (
                  <li key={item}>
                    <Inline text={item} />
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : null}
      {section.steps?.length ? (
        <ol className={styles.steps}>
          {section.steps.map((s, i) => (
            <li key={i} className={styles.step}>
              <p>
                <Inline text={s.do} />
              </p>
              {s.see ? (
                <p className={styles.see}>
                  <Inline text={s.see} />
                </p>
              ) : null}
              {s.image ? <Shot image={s.image} /> : null}
            </li>
          ))}
        </ol>
      ) : null}
      <Paragraphs items={section.after} />
    </section>
  );
}

/** One guide: the lead, Before you start, the parts with their steps, and If something goes wrong. */
export function GuideView({ guide }: { guide: Guide }) {
  const at = GUIDES.findIndex((g) => g.slug === guide.slug);
  const previous = at > 0 ? GUIDES[at - 1] : null;
  const next = at >= 0 && at < GUIDES.length - 1 ? GUIDES[at + 1] : null;

  return (
    <article className={`${publicStyles.doc} ${styles.guide}`}>
      <p className={styles.crumb}>
        <Link href="/help">Help</Link>
      </p>
      <h1>{guide.title}</h1>
      <p className={styles.lead}>
        <Inline text={guide.lead} />
      </p>

      <section className={styles.section} aria-labelledby="before-you-start">
        <h2 id="before-you-start">Before you start</h2>
        <ul>
          {guide.before.map((b) => (
            <li key={b}>
              <Inline text={b} />
            </li>
          ))}
        </ul>
      </section>

      {guide.sections.length > 1 ? (
        <nav className={styles.toc} aria-labelledby="on-this-page">
          <h2 id="on-this-page" className={styles.tocTitle}>
            On this page
          </h2>
          <ol>
            {guide.sections.map((s) => (
              <li key={s.id}>
                <a href={`#${s.id}`}>{s.title}</a>
              </li>
            ))}
            <li>
              <a href={`#${TROUBLE_ID}`}>If something goes wrong</a>
            </li>
          </ol>
        </nav>
      ) : null}

      {guide.sections.map((s) => (
        <SectionView key={s.id} section={s} />
      ))}

      <section className={styles.section} aria-labelledby={TROUBLE_ID}>
        <h2 id={TROUBLE_ID}>If something goes wrong</h2>
        <dl className={styles.trouble}>
          {guide.trouble.map((t) => (
            <div key={t.problem}>
              <dt>
                <Inline text={t.problem} />
              </dt>
              <dd>
                <Inline text={t.fix} />
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <nav className={styles.pager} aria-label="Other guides">
        {previous ? (
          <Link href={helpHref(previous.slug)} className={styles.pagerLink}>
            <span className={styles.pagerLabel}>Previous guide</span>
            {previous.title}
          </Link>
        ) : (
          <span />
        )}
        {next ? (
          <Link href={helpHref(next.slug)} className={`${styles.pagerLink} ${styles.pagerNext}`}>
            <span className={styles.pagerLabel}>Next guide</span>
            {next.title}
          </Link>
        ) : null}
      </nav>
    </article>
  );
}
