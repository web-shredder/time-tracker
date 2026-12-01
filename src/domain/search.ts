// Search matching for the list screens and the command menu. A query matches when every word in
// it is found in the text, in any order: "retainer acme" finds "Acme / Retainer". Accents and
// case are ignored. The score ranks a match: the whole query at the start of the name first, then
// every word at the start of a word, then words found inside words.

/** Lowercase, without accents, punctuation as spaces, single spaces. */
export function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function queryWords(query: string): string[] {
  const n = normalize(query);
  return n ? n.split(" ") : [];
}

/** True when each query word is in one of the texts. An empty query matches everything. */
export function matchWords(query: string | string[], ...texts: (string | null | undefined)[]): boolean {
  const words = Array.isArray(query) ? query : queryWords(query);
  if (words.length === 0) return true;
  const hay = normalize(texts.filter(Boolean).join(" "));
  return words.every((w) => hay.includes(w));
}

/**
 * How well `query` matches a record whose main name is `label` and whose other words are `extra`
 * (a project's client, a person's email). 0 is no match; higher is better.
 */
export function matchScore(query: string, label: string, extra = ""): number {
  const words = queryWords(query);
  if (words.length === 0) return 1;
  if (!matchWords(words, label, extra)) return 0;
  const name = normalize(label);
  const whole = words.join(" ");
  if (name === whole) return 100;
  if (name.startsWith(whole)) return 80;
  const all = ` ${normalize(`${label} ${extra}`)}`;
  const atWordStart = words.filter((w) => all.includes(` ${w}`)).length;
  const inName = words.filter((w) => name.includes(w)).length;
  return 20 + Math.round((atWordStart / words.length) * 30) + Math.round((inName / words.length) * 20);
}

export type Rankable = { kind: string; label: string; detail?: string; archived?: boolean };

/** The order kinds appear in the command menu when their scores tie. */
export const KIND_ORDER = ["project", "client", "person", "task", "report"] as const;

/**
 * Ranks command menu results: the best match first, an archived record after an active one with
 * the same score, then the kind order, then name. Records that do not match are dropped.
 * `recent` holds ids the person opened lately, which move ahead of equal matches.
 */
export function rankResults<T extends Rankable & { id: string }>(query: string, items: T[], recent: string[] = []): T[] {
  const scored = items
    .map((item) => {
      let score = matchScore(query, item.label, item.detail ?? "");
      if (score > 0 && item.archived) score -= 15;
      if (score > 0 && recent.includes(item.id)) score += 5;
      return { item, score };
    })
    .filter((x) => x.score > 0);
  const kindRank = (k: string) => {
    const i = (KIND_ORDER as readonly string[]).indexOf(k);
    return i === -1 ? KIND_ORDER.length : i;
  };
  scored.sort(
    (a, b) => b.score - a.score || kindRank(a.item.kind) - kindRank(b.item.kind) || a.item.label.localeCompare(b.item.label),
  );
  return scored.map((x) => x.item);
}

/** Report screens the command menu finds by name, and the lowest role that opens each. */
export const REPORT_PAGES: { path: string; label: string; minRole: "member" | "manager" }[] = [
  { path: "reports/time", label: "Time report", minRole: "member" },
  { path: "reports/capacity", label: "Capacity report", minRole: "member" },
  { path: "reports/trends", label: "Trends", minRole: "member" },
  { path: "reports/retainers", label: "Retainers report", minRole: "manager" },
  { path: "reports/renewals", label: "Renewals report", minRole: "manager" },
  { path: "reports/efficiency", label: "Efficiency report", minRole: "manager" },
];
