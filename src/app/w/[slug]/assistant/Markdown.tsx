"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { isWorkspaceLink } from "@/domain/assistant/links";
import styles from "./Assistant.module.css";

// The light Markdown the agents write: paragraphs, bullet and numbered lists, **bold**, links and
// pipe tables. It builds React elements, never HTML, so text from the model cannot inject markup.
// Only links into this workspace become links; any other link is drawn as its text.

type Block =
  | { kind: "p"; lines: string[] }
  | { kind: "ul" | "ol"; items: string[] }
  | { kind: "table"; head: string[]; rows: string[][]; numeric: boolean[] };

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());

const NUMERIC = /^[-+]?\$?[\d,]+(\.\d+)?%?$|^\d+:\d{2}$/;

export function parseBlocks(text: string): Block[] {
  const lines = text.replace(/\r/g, "").split("\n");
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") {
      i++;
      continue;
    }
    if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(cells(lines[i++]));
      const numeric = head.map((_, c) => rows.length > 0 && rows.every((r) => r[c] === undefined || r[c] === "" || NUMERIC.test(r[c].replace(/\*\*/g, ""))));
      blocks.push({ kind: "table", head, rows, numeric });
      continue;
    }
    const bullet = /^\s*[-*]\s+(.*)$/;
    const number = /^\s*\d+[.)]\s+(.*)$/;
    if (bullet.test(line) || number.test(line)) {
      const kind = bullet.test(line) ? "ul" : "ol";
      const re = kind === "ul" ? bullet : number;
      const items: string[] = [];
      while (i < lines.length && re.test(lines[i])) items.push(re.exec(lines[i++])![1]);
      blocks.push({ kind, items });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() !== "" && !/^\s*([-*]|\d+[.)])\s+/.test(lines[i]) && !/^\s*\|/.test(lines[i])) {
      para.push(lines[i++].replace(/^#{1,6}\s+/, ""));
    }
    if (para.length === 0) para.push(lines[i++]);
    blocks.push({ kind: "p", lines: para });
  }
  return blocks;
}

function inline(text: string, slug: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] !== undefined) {
      out.push(<strong key={`${key}-b${n++}`}>{m[1]}</strong>);
    } else if (isWorkspaceLink(m[3], slug)) {
      out.push(
        <Link key={`${key}-l${n++}`} href={m[3]} className={styles.link}>
          {m[2]}
        </Link>,
      );
    } else {
      out.push(m[2]);
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Markdown({ text, slug }: { text: string; slug: string }) {
  return (
    <div className={styles.prose}>
      {parseBlocks(text).map((b, i) => {
        const k = `b${i}`;
        if (b.kind === "p")
          return (
            <p key={k}>
              {b.lines.map((l, j) => (
                <span key={j}>
                  {j > 0 ? <br /> : null}
                  {inline(l, slug, `${k}-${j}`)}
                </span>
              ))}
            </p>
          );
        if (b.kind === "ul" || b.kind === "ol") {
          const List = b.kind;
          return (
            <List key={k}>
              {b.items.map((it, j) => (
                <li key={j}>{inline(it, slug, `${k}-${j}`)}</li>
              ))}
            </List>
          );
        }
        if (b.kind !== "table") return null;
        return (
          <div key={k} className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  {b.head.map((h, j) => (
                    <th key={j} data-numeric={b.numeric[j] ? "" : undefined}>
                      {inline(h, slug, `${k}-h${j}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((r, ri) => (
                  <tr key={ri}>
                    {b.head.map((_, j) => (
                      <td key={j} data-numeric={b.numeric[j] ? "" : undefined}>
                        {inline(r[j] ?? "", slug, `${k}-${ri}-${j}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
    </div>
  );
}
