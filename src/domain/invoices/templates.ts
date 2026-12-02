// Email templates for invoices and estimates: plain text with a fixed set of placeholders. The
// values are plain text too; the HTML version escapes every character, so nothing a person types
// becomes markup.

export const PLACEHOLDERS = ["{number}", "{amount}", "{due_amount}", "{due_date}", "{issue_date}", "{client}", "{workspace}", "{link}"] as const;

export type TemplateValues = {
  number: string;
  amount: string;
  dueAmount?: string;
  dueDate?: string;
  issueDate: string;
  client: string;
  workspace: string;
  link: string;
};

/** Replaces each known placeholder; unknown braces stay as typed. */
export function fillTemplate(text: string, v: TemplateValues): string {
  const map: Record<string, string> = {
    "{number}": v.number,
    "{amount}": v.amount,
    "{due_amount}": v.dueAmount ?? v.amount,
    "{due_date}": v.dueDate ?? "",
    "{issue_date}": v.issueDate,
    "{client}": v.client,
    "{workspace}": v.workspace,
    "{link}": v.link,
  };
  return text.replace(/\{[a-z_]+\}/g, (m) => (m in map ? map[m] : m));
}

/** Placeholders in a template that the app does not know, for a settings warning. */
export function unknownPlaceholders(text: string): string[] {
  const known = new Set<string>(PLACEHOLDERS);
  return [...new Set(text.match(/\{[a-z_]+\}/g) ?? [])].filter((m) => !known.has(m));
}

/** "July 4, 2026". */
export function longDate(date: string | null | undefined): string {
  if (!date) return "";
  return new Date(`${date.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" });
}

const EMAIL = /^[^@\s<>",;()[\]\\]+@[^@\s<>",;()[\]\\]+\.[^@\s<>",;()[\]\\]+$/;

/** Checks a list of recipients: 1 to 10 distinct addresses, each a plain address. */
export function cleanRecipients(raw: { name?: string; email: string }[]): { ok: true; list: { name: string; email: string }[] } | { ok: false; error: string } {
  const seen = new Set<string>();
  const list: { name: string; email: string }[] = [];
  for (const r of raw) {
    const email = String(r?.email ?? "").trim();
    if (!email) continue;
    if (email.length > 254 || !EMAIL.test(email)) return { ok: false, error: `"${email.slice(0, 80)}" is not an email address.` };
    const key = email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const name = String(r?.name ?? "").replace(/[\u0000-\u001f\u007f<>"]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
    list.push({ name, email });
  }
  if (list.length === 0) return { ok: false, error: "Add at least one recipient." };
  if (list.length > 10) return { ok: false, error: "Send to at most 10 recipients at once." };
  return { ok: true, list };
}
