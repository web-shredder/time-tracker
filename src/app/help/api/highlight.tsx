import type { ReactNode } from "react";
import styles from "./api.module.css";

// A small tokenizer for the docs' code samples: JSON, shell (curl), JavaScript and Python. It marks
// strings, numbers, keys, keywords, literals, flags, variables and comments; everything else stays
// plain text. It runs on the server, so pages carry no highlighter.

export type CodeLang = "json" | "shell" | "js" | "python" | "text";

type Kind = "str" | "num" | "key" | "kw" | "lit" | "flag" | "var" | "com" | "punct";
type Rule = [Kind | null, RegExp];

const STR_D = /"(?:[^"\\\n]|\\.)*"/y;
const STR_S = /'(?:[^'\\\n]|\\.)*'/y;
const NUM = /-?\b\d+(?:\.\d+)?\b/y;
const PUNCT = /[{}[\](),:;]/y;
const WORD = /[A-Za-z_$][\w$]*/y;

const RULES: Record<Exclude<CodeLang, "text">, Rule[]> = {
  json: [
    ["key", /"(?:[^"\\\n]|\\.)*"(?=\s*:)/y],
    ["str", STR_D],
    ["lit", /\b(?:true|false|null)\b/y],
    ["num", NUM],
    ["punct", PUNCT],
  ],
  shell: [
    ["com", /#[^\n]*/y],
    ["kw", /\bcurl\b/y],
    ["var", /\$[A-Z_][A-Z0-9_]*/y],
    ["str", STR_D],
    ["str", STR_S],
    ["flag", /(?<=\s)--?[A-Za-z][\w-]*/y],
    [null, WORD],
  ],
  js: [
    ["com", /\/\/[^\n]*/y],
    ["str", /`(?:[^`\\]|\\.)*`/y],
    ["str", STR_D],
    ["str", STR_S],
    ["kw", /\b(?:const|let|await|async|new|return|function)\b/y],
    ["lit", /\b(?:true|false|null|undefined)\b/y],
    ["key", /[A-Za-z_][\w]*(?=\s*:)/y],
    ["num", NUM],
    [null, WORD],
    ["punct", PUNCT],
  ],
  python: [
    ["com", /#[^\n]*/y],
    ["str", /f?"(?:[^"\\\n]|\\.)*"/y],
    ["str", STR_S],
    ["kw", /\b(?:import|from|def|return|print)\b/y],
    ["lit", /\b(?:True|False|None)\b/y],
    ["num", NUM],
    [null, WORD],
    ["punct", PUNCT],
  ],
};

const CLASS: Record<Kind, string | undefined> = {
  str: styles.tStr,
  num: styles.tNum,
  key: styles.tKey,
  kw: styles.tKw,
  lit: styles.tLit,
  flag: styles.tFlag,
  var: styles.tVar,
  com: styles.tCom,
  punct: styles.tPunct,
};

export function tokenize(code: string, lang: CodeLang): { kind: Kind | null; text: string }[] {
  if (lang === "text") return [{ kind: null, text: code }];
  const rules = RULES[lang];
  const out: { kind: Kind | null; text: string }[] = [];
  let plain = "";
  let i = 0;
  outer: while (i < code.length) {
    for (const [kind, re] of rules) {
      re.lastIndex = i;
      const m = re.exec(code);
      if (m && m[0].length > 0) {
        if (kind === null) {
          plain += m[0];
        } else {
          if (plain) out.push({ kind: null, text: plain });
          plain = "";
          out.push({ kind, text: m[0] });
        }
        i += m[0].length;
        continue outer;
      }
    }
    plain += code[i];
    i += 1;
  }
  if (plain) out.push({ kind: null, text: plain });
  return out;
}

export function Highlight({ code, lang }: { code: string; lang: CodeLang }): ReactNode {
  return tokenize(code, lang).map((t, i) =>
    t.kind ? (
      <span key={i} className={CLASS[t.kind]}>
        {t.text}
      </span>
    ) : (
      t.text
    ),
  );
}

/** The language of a code block in the content, from its first characters. */
export function guessLang(code: string): CodeLang {
  const t = code.trimStart();
  if (t.startsWith("curl")) return "shell";
  if (t.startsWith("{") || t.startsWith("[")) return "json";
  return "text";
}
