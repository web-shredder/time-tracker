/**
 * The key for "events with the same name": a calendar event title in lowercase with spacing
 * collapsed, leading "re:" and "fwd:" removed, emoji removed, and trailing dates, times and
 * counters such as "(2)", "#14", "- week 3", "11/30" or "10:30 AM" removed. A title that is
 * nothing but a date or counter is kept as it is (lowercase), so it never becomes empty.
 */

const MAX = 200;

const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const TIME = "\\d{1,2}(?::\\d{2})?\\s*(?:a\\.?m\\.?|p\\.?m\\.?)|\\d{1,2}:\\d{2}";

// Each pattern matches one trailing piece; they are removed one at a time until none matches.
const TRAILING: RegExp[] = [
  // (2), (Nov 30), [draft 3]: a bracketed piece that holds a counter or a date.
  new RegExp(`[(\\[]\\s*(?:\\d+|#\\d+|${MONTH}\\.?\\s+\\d{1,2}(?:,?\\s*\\d{4})?|\\d{1,2}/\\d{1,2}(?:/\\d{2,4})?)\\s*[)\\]]$`),
  // #14, no. 14
  /(?:#|\bno\.\s*)\d+$/,
  // week 3, wk 3, session 4, part 2, day 5
  /\b(?:week|wk|session|part|day|sprint\s+day)\s*\d+$/,
  // 2026-11-30, 11/30, 11/30/2026, 30.11.2026
  /\b\d{4}-\d{2}-\d{2}$/,
  /\b\d{1,2}[/.]\d{1,2}(?:[/.]\d{2,4})?$/,
  // Nov 30, November 30, 2026, 30 Nov
  new RegExp(`\\b${MONTH}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s*\\d{4})?$`),
  new RegExp(`\\b\\d{1,2}\\s+${MONTH}(?:,?\\s*\\d{4})?$`),
  // 10am, 10:30 AM, 3pm - 4pm
  new RegExp(`\\b(?:${TIME})(?:\\s*(?:-|–|—|to)\\s*(?:${TIME}))?$`),
  // A bare year at the end, 2026.
  /\b(?:19|20)\d{2}$/,
];

/** Separators left at the end after a piece is removed. */
const TRAIL_SEPARATORS = /[\s\-–—:|,/·•.]+$/;

const EMOJI = /[\p{Extended_Pictographic}\u{FE0F}\u{FE0E}\u{200D}\u{20E3}\u{1F3FB}-\u{1F3FF}]/gu;

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function normalizeTitle(title: string): string {
  if (typeof title !== "string") return "";
  const base = collapse(title.toLowerCase().replace(EMOJI, " "));
  if (base === "") return "";

  let text = base;
  // Leading reply and forward markers, as many as there are.
  for (;;) {
    const next = text.replace(/^(?:re|fwd?|fw)\s*:\s*/, "");
    if (next === text) break;
    text = next;
  }

  for (let guard = 0; guard < 20; guard++) {
    let changed = false;
    for (const pattern of TRAILING) {
      const next = text.replace(pattern, "").replace(TRAIL_SEPARATORS, "");
      if (next !== text) {
        text = next;
        changed = true;
      }
    }
    if (!changed) break;
  }

  text = collapse(text);
  if (text === "") text = base;
  return text.slice(0, MAX);
}
