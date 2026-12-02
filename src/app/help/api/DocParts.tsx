import Link from "next/link";
import type { ReactNode } from "react";
import { OBJECTS, type Field, type ObjectName } from "@/domain/harvest-api/fields";
import type { Param, Route } from "@/domain/harvest-api/routes";
import { apiHref, docsHref } from "../docs-paths";
import { exampleResponse, type Block } from "./_content";
import { DOCS_COPY } from "./_nav";
import { AnchorLink, CodeTabs, CopyButton } from "./DocsClient";
import { guessLang, Highlight, type CodeLang } from "./highlight";
import { typeText } from "./markdown";
import { LANGS, samplesFor } from "./samples";
import styles from "./api.module.css";

// Server-rendered parts of the API docs: text with its marks, code blocks, tables and endpoint
// sections.

const MARK = /\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;
// In plain text: addresses, API paths, file paths, scopes and snake_case names read as code.
const CODE = /https?:\/\/[^\s)]+[^\s).,;:]|(?<![\w/])\/(?:api|v2|reports)[\w/{}.-]*[\w}]|\b[\w-]+(?:\/[\w.-]+)+\.md\b|\b(?:reports|rates|people|time|projects|clients):(?:read|write)\b|\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b|\$[A-Z_]+/g;

function codeSpans(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(CODE)) {
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    out.push(
      <code key={`${key}-${at}`} className={styles.inlineCode}>
        {/[/.]/.test(m[0]) ? <Breakable text={m[0]} /> : m[0]}
      </code>,
    );
    last = at + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Content text with **bold**, [links](/path) and code-looking words set in the code face. */
export function DocText({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(MARK)) {
    const at = m.index ?? 0;
    if (at > last) out.push(...codeSpans(text.slice(last, at), `t${at}`));
    if (m[1] !== undefined) out.push(<strong key={at}>{m[1]}</strong>);
    else
      out.push(
        <Link key={at} href={docsHref(m[3])}>
          {m[2]}
        </Link>,
      );
    last = at + m[0].length;
  }
  if (last < text.length) out.push(...codeSpans(text.slice(last), "end"));
  return <>{out}</>;
}

const LANG_LABEL: Record<CodeLang, string> = { json: "JSON", shell: "Shell", js: "JavaScript", python: "Python", text: "Text" };

/** A code block with a label strip and Copy. */
export function CodeBlock({ code, lang, label, status, tall }: { code: string; lang: CodeLang; label?: string; status?: number; tall?: boolean }) {
  const name = label ?? LANG_LABEL[lang];
  return (
    <figure className={styles.codeBlock}>
      <figcaption className={styles.codeHead}>
        <span className={styles.codeLabel}>
          {name}
          {status ? <span className={styles.statusCode}>{status}</span> : null}
        </span>
        <CopyButton text={code} what={name.toLowerCase()} />
      </figcaption>
      <pre className={styles.pre} tabIndex={0} data-tall={tall ? "" : undefined} aria-label={`${name} code`}>
        <code>
          <Highlight code={code} lang={lang} />
        </code>
      </pre>
    </figure>
  );
}

function Pre({ code, lang, label }: { code: string; lang: CodeLang; label: string }) {
  return (
    <pre className={styles.pre} tabIndex={0} aria-label={`${label} code`}>
      <code>
        <Highlight code={code} lang={lang} />
      </code>
    </pre>
  );
}

/** A content table. The Errors page's status codes get the code face and a color per class. */
function ContentTable({ head, rows }: { head: string[]; rows: string[][] }) {
  const statusTable = head[0] === "Code";
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((c, j) =>
                j === 0 ? (
                  <th key={j} scope="row" className={styles.rowHead}>
                    {statusTable ? (
                      <span className={styles.status} data-class={c[0]}>
                        {c}
                      </span>
                    ) : /^[a-z_:]+$/.test(c) ? (
                      <code className={styles.name}>{c}</code>
                    ) : (
                      <DocText text={c} />
                    )}
                  </th>
                ) : (
                  <td key={j}>{/^(integer|string|boolean|object|number)( or null)?$/.test(c) ? <span className={styles.type}>{c}</span> : <DocText text={c} />}</td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function BlockView({ block, label }: { block: Block; label?: string }) {
  if (block.kind === "p")
    return (
      <p>
        <DocText text={block.text} />
      </p>
    );
  if (block.kind === "list")
    return (
      <ul>
        {block.items.map((item) => (
          <li key={item}>
            <DocText text={item} />
          </li>
        ))}
      </ul>
    );
  if (block.kind === "code") return <CodeBlock code={block.text} lang={guessLang(block.text)} label={label} />;
  return <ContentTable head={block.head} rows={block.rows} />;
}

export function MethodBadge({ method }: { method: string }) {
  return (
    <span className={styles.method} data-method={method}>
      {method}
    </span>
  );
}

/** A URL or path that may wrap only after a slash or a dot, never inside a word. */
export function Breakable({ text }: { text: string }) {
  return (
    <>
      {text.split(/(?<=[/.])/).map((part, i) => (
        <span key={i} className={styles.nobr}>
          {i > 0 ? <wbr /> : null}
          {part}
        </span>
      ))}
    </>
  );
}

/** The path with its {id} parts marked; it wraps only after a slash. */
export function PathText({ path }: { path: string }) {
  return (
    <>
      {path.split(/(?<=\/)/).map((seg, i) => (
        <span key={i} className={styles.nobr}>
          {i > 0 ? <wbr /> : null}
          {seg.split(/(\{[a-z_]+\})/).map((part, j) =>
            part.startsWith("{") ? (
              <span key={j} className={styles.pathParam}>
                {part}
              </span>
            ) : (
              part
            ),
          )}
        </span>
      ))}
    </>
  );
}

function TypeCell({ field, objects }: { field: Pick<Field, "type" | "nullable">; objects: Set<string> }) {
  const t = field.type;
  if (typeof t === "object") {
    const name = "object" in t ? t.object : t.array;
    const text = typeText(field);
    if (objects.has(name)) {
      const [before, after] = text.split(name);
      return (
        <span className={styles.type}>
          {before}
          <a href={`#object-${name.replace(/_/g, "-")}`}>{name}</a>
          {after}
        </span>
      );
    }
    return <span className={styles.type}>{text}</span>;
  }
  return <span className={styles.type}>{typeText(field)}</span>;
}

/** Parameters: name with Required under it, type, description. */
export function ParamTable({ params, caption }: { params: Param[]; caption: string }) {
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <caption className={styles.srOnly}>{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col" className={styles.colType}>
              Type
            </th>
            <th scope="col">Description</th>
          </tr>
        </thead>
        <tbody>
          {params.map((p) => (
            <tr key={p.name}>
              <th scope="row" className={styles.rowHead}>
                <code className={styles.name}>{p.name}</code>
                <span className={`${styles.type} ${styles.typeInline}`}>{p.type}</span>
                {p.required ? <span className={styles.required}>Required</span> : <span className={styles.srOnly}>Optional</span>}
              </th>
              <td className={styles.colType}>
                <span className={styles.type}>{p.type}</span>
              </td>
              <td>
                <DocText text={p.text} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function FieldTable({ name, objects }: { name: ObjectName; objects: Set<string> }) {
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <caption className={styles.srOnly}>Fields of the {name.replace(/_/g, " ")} object</caption>
        <thead>
          <tr>
            <th scope="col">Field</th>
            <th scope="col" className={styles.colType}>
              Type
            </th>
            <th scope="col">Description</th>
          </tr>
        </thead>
        <tbody>
          {OBJECTS[name].map((f) => (
            <tr key={f.name}>
              <th scope="row" className={styles.rowHead}>
                <code className={styles.name}>{f.name}</code>
                <span className={styles.typeInline}>
                  <TypeCell field={f} objects={objects} />
                </span>
              </th>
              <td className={styles.colType}>
                <TypeCell field={f} objects={objects} />
              </td>
              <td>
                <DocText text={f.note ? `${f.text} ${f.note}` : f.text} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Heading({ id, title }: { id: string; title: string }) {
  return (
    <h2 id={`${id}-title`}>
      <span>{title}</span>
      <AnchorLink id={id} title={title} />
    </h2>
  );
}

function Returns({ route, objects }: { route: Route; objects: Set<string> }) {
  const r = route.response;
  const link = (name: string) =>
    objects.has(name) ? <a href={`#object-${name.replace(/_/g, "-")}`}>{name.replace(/_/g, " ")} object</a> : <>{name.replace(/_/g, " ")} object</>;
  if (r.kind === "object")
    return (
      <p>
        Status <code className={styles.inlineCode}>{route.status}</code> with a {link(r.object)}.
      </p>
    );
  if (r.kind === "list")
    return (
      <p>
        Status <code className={styles.inlineCode}>{route.status}</code> with a page of {link(r.object)}s under <code className={styles.inlineCode}>{r.key}</code>, and the{" "}
        <Link href={apiHref("pagination")}>pagination</Link> fields.
      </p>
    );
  return (
    <p>
      Status <code className={styles.inlineCode}>{route.status}</code>. {DOCS_COPY.noBody}
    </p>
  );
}

/** One endpoint: description, parameters and what it returns, with the request and response beside them. */
export function EndpointSection({ route, id, base, objects }: { route: Route; id: string; base: string; objects: Set<string> }) {
  const samples = samplesFor(route, base);
  const example = exampleResponse(route, base);
  const path = `/api${route.path}`;
  const notes = route.notes ?? [];
  return (
    <section id={id} className={styles.endpoint} aria-labelledby={`${id}-title`} data-endpoint={`${route.method} ${path}`}>
      <div className={styles.endpointText}>
        <Heading id={id} title={route.summary} />
        <div className={styles.endpointLine}>
          <MethodBadge method={route.method} />
          <code className={styles.path}>
            <PathText path={path} />
          </code>
          <CopyButton text={`${base}${path}`} what="address" />
        </div>
        <dl className={styles.meta}>
          <div>
            <dt>Scope</dt>
            <dd>
              <code className={styles.inlineCode}>{route.scope}</code>
            </dd>
          </div>
          {route.report ? (
            <div>
              <dt>Rate limit</dt>
              <dd>
                <Link href={apiHref("rate-limits")}>reports</Link>
              </dd>
            </div>
          ) : null}
        </dl>
        {route.support !== "supported" || notes.length ? (
          <div className={styles.callout} data-tone={route.support === "supported" ? "muted" : undefined}>
            <p className={styles.calloutTitle}>{route.support === "not_supported" ? DOCS_COPY.notSupported : route.support === "differences" ? DOCS_COPY.differs : "Note"}</p>
            {notes.length > 1 ? (
              <ul>
                {notes.map((n) => (
                  <li key={n}>
                    <DocText text={n} />
                  </li>
                ))}
              </ul>
            ) : notes.length ? (
              <p>
                <DocText text={notes[0]} />
              </p>
            ) : null}
          </div>
        ) : null}
        {route.query?.length ? (
          <>
            <h3 className={styles.h3}>Query parameters</h3>
            <ParamTable params={route.query} caption={`Query parameters of ${route.summary}`} />
          </>
        ) : null}
        {route.body?.length ? (
          <>
            <h3 className={styles.h3}>Body, as JSON or form fields</h3>
            <ParamTable params={route.body} caption={`Body fields of ${route.summary}`} />
          </>
        ) : null}
        <h3 className={styles.h3}>{DOCS_COPY.returns}</h3>
        <Returns route={route} objects={objects} />
      </div>
      <div className={styles.endpointCode}>
        <CodeTabs
          title={`${route.summary} request`}
          tabs={LANGS.map((l) => ({ id: l.id, label: l.label, code: samples[l.id], body: <Pre code={samples[l.id]} lang={l.highlight} label={l.label} /> }))}
        />
        {example ? (
          <CodeBlock code={example} lang="json" label="Response" status={route.status} tall />
        ) : (
          <figure className={styles.codeBlock}>
            <figcaption className={styles.codeHead}>
              <span className={styles.codeLabel}>
                Response {route.support === "supported" || route.support === "differences" ? <span className={styles.statusCode}>{route.status}</span> : null}
              </span>
            </figcaption>
            <p className={styles.emptyBody}>{route.support === "not_supported" ? DOCS_COPY.notSupportedBody : DOCS_COPY.noBody}</p>
          </figure>
        )}
      </div>
    </section>
  );
}
