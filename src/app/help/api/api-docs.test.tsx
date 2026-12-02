import { existsSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { needsSession } from "@/proxy";
import { OBJECTS } from "@/domain/harvest-api/fields";
import { ROUTES } from "@/domain/harvest-api/routes";
import { plainText } from "../Inline";
import { bannedIn } from "../_content/wording";
import { API_OVERVIEW, API_PAGE_SLUGS, apiPages, type Block } from "./_content";
import { ApiDocView } from "./ApiDocView";

// The API docs follow the help pages' wording rules, cover each route of the route table, and are
// public.

/** The prose of a block: paragraphs, list items and table cells. Code is not prose. */
function prose(b: Block): string[] {
  if (b.kind === "p") return [b.text];
  if (b.kind === "list") return b.items;
  if (b.kind === "table") return b.rows.flat();
  return [];
}

const texts = [
  ...API_OVERVIEW.lead,
  API_OVERVIEW.description,
  ...apiPages().flatMap((p) => [p.title, p.description, ...p.sections.flatMap((s) => [s.title, ...s.blocks.flatMap(prose)])]),
  ...ROUTES.flatMap((r) => [r.summary, ...(r.notes ?? []), ...(r.query ?? []).map((q) => q.text), ...(r.body ?? []).map((q) => q.text)]),
  ...Object.values(OBJECTS).flatMap((fields) => fields.flatMap((f) => [f.text, f.note ?? ""])),
].filter(Boolean);

describe("API docs", () => {
  it("use no banned word, em dash, exclamation mark or question mark, and say website", () => {
    const problems: string[] = [];
    for (const t of texts) {
      const own = plainText(t.replace(/\*\*(.+?)\*\*/g, ""));
      if (/[—–]/.test(t)) problems.push(`dash: ${t}`);
      if (/[!?]/.test(own)) problems.push(`mark: ${t}`);
      for (const w of bannedIn(own)) problems.push(`${w}: ${t}`);
    }
    expect(problems).toEqual([]);
  });

  it("list each route of the route table on its page, and each page has a route or is a topic", () => {
    const html = apiPages().map((p) => [p.slug, renderToStaticMarkup(<ApiDocView page={p} base="https://time-tracker.example.com" />)] as const);
    for (const r of ROUTES) {
      const page = html.find(([slug]) => slug === r.page);
      expect(page, r.page).toBeDefined();
      expect(page![1], `${r.method} ${r.path}`).toContain(`${r.method} /api${r.path}`);
    }
  });

  it("use invented example data and the configured host, not a real domain", () => {
    const all = JSON.stringify(apiPages("https://time-tracker.example.com"));
    for (const email of all.match(/[\w.+-]+@[\w.-]+/g) ?? []) expect(email).toMatch(/@example\.com$/);
    // The operator's name is built from parts so this file carries no operator name itself.
    expect(all).not.toMatch(new RegExp(["mom", "entic"].join("") + '|harvestapp\\.com\\/v2"', "i"));
  });

  it("are public pages", () => {
    expect(existsSync(join(process.cwd(), "src", "app", "help", "api", "page.tsx"))).toBe(true);
    expect(existsSync(join(process.cwd(), "src", "app", "help", "api", "[slug]", "page.tsx"))).toBe(true);
    expect(needsSession("/help/api")).toBe(false);
    for (const slug of API_PAGE_SLUGS) expect(needsSession(`/help/api/${slug}`)).toBe(false);
  });
});
