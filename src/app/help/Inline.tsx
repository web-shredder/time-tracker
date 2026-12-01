import Link from "next/link";
import type { ReactNode } from "react";

const MARK = /\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;

/** Guide text with its two marks: **bold** for on-screen words and [text](href) for links. */
export function Inline({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(MARK)) {
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    if (m[1] !== undefined) out.push(<strong key={at}>{m[1]}</strong>);
    else
      out.push(
        <Link key={at} href={m[3]}>
          {m[2]}
        </Link>,
      );
    last = at + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}

/** The text without its marks, for metadata and tests. */
export function plainText(text: string): string {
  return text.replace(MARK, (_m, bold: string | undefined, label: string | undefined) => bold ?? label ?? "");
}

/** Internal link targets in a text, such as "/help/set-up". */
export function linkTargets(text: string): string[] {
  return [...text.matchAll(MARK)].filter((m) => m[3] !== undefined).map((m) => m[3]);
}
