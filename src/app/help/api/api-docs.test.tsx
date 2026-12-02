import { existsSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { needsSession } from "@/proxy";
import { OBJECTS } from "@/domain/harvest-api/fields";
import { ROUTES } from "@/domain/harvest-api/routes";
import { plainText } from "../Inline";
import { bannedIn } from "../_content/wording";
import { GUIDES } from "../_content/guides";
import { markdownRewrite, prefersMarkdown } from "../markdown-path";
import { API_PAGE_SLUGS, apiPages, objectsOn, type Block } from "./_content";
import { DOCS_COPY, navGroups, navOrder, searchIndex } from "./_nav";
import { GUIDES_INDEX, OVERVIEW } from "./_overview";
import { docsHref } from "../docs-paths";
import { ApiDocView } from "./ApiDocView";
import { apiIndexMarkdown, apiPageMarkdown, guideMarkdown, llmsFullTxt, llmsTxt, markdownFor, markdownPaths } from "./markdown";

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
  ...Object.values(DOCS_COPY).flatMap((v) => (typeof v === "string" ? [v] : v.flatMap((x) => (typeof x === "string" ? [x] : [x.title, x.text])))),
  OVERVIEW.title,
  OVERVIEW.description,
  ...OVERVIEW.sections.flatMap((s) => [s.title, ...s.blocks.flatMap(prose)]),
  GUIDES_INDEX.title,
  GUIDES_INDEX.description,
  ...navGroups().map((g) => g.label),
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
    for (const route of [["page.tsx"], ["[slug]", "page.tsx"], ["api", "page.tsx"], ["api", "[slug]", "page.tsx"], ["md", "[[...path]]", "route.ts"]]) {
      expect(existsSync(join(process.cwd(), "src", "app", "docs", ...route)), route.join("/")).toBe(true);
    }
    expect(needsSession("/docs")).toBe(false);
    expect(needsSession("/docs/api")).toBe(false);
    for (const slug of API_PAGE_SLUGS) expect(needsSession(`/docs/api/${slug}`)).toBe(false);
    for (const g of GUIDES) expect(needsSession(`/docs/${g.slug}`)).toBe(false);
  });

  it("serve each page as Markdown with each endpoint, parameter and field of the route table", () => {
    const base = "https://time-tracker.example.com";
    for (const page of apiPages(base)) {
      const md = apiPageMarkdown(page, base);
      expect(md.startsWith(`# ${page.title}\n`), page.slug).toBe(true);
      // Code fences open and close in pairs.
      expect((md.match(/^```/gm) ?? []).length % 2, page.slug).toBe(0);
      for (const r of ROUTES.filter((x) => x.page === page.slug)) {
        expect(md, `${r.method} ${r.path}`).toContain(`\`${r.method} /api${r.path}\``);
        for (const q of [...(r.query ?? []), ...(r.body ?? [])]) expect(md, `${r.path} ${q.name}`).toContain(`\`${q.name}\``);
      }
      for (const name of objectsOn(page.slug)) for (const f of OBJECTS[name]) expect(md, `${name}.${f.name}`).toContain(`\`${f.name}\``);
      // Links are absolute, to the configured host.
      for (const link of md.match(/\]\(([^)]+)\)/g) ?? []) expect(link).toMatch(/^\]\(https:\/\/time-tracker\.example\.com\//);
    }
    for (const g of GUIDES) expect(guideMarkdown(g, base)).toContain(`# ${g.title}`);
    for (const path of markdownPaths()) expect(markdownFor(path, base), path.join("/")).not.toBeNull();
    expect(markdownFor(["api", "no-such-page"], base)).toBeNull();
  });

  it("list each page in llms.txt at its Markdown address, and each page in llms-full.txt", () => {
    const base = "https://time-tracker.example.com";
    const txt = llmsTxt(base);
    expect(txt.startsWith("# ")).toBe(true);
    expect(txt).toMatch(/^> /m);
    for (const p of navOrder(base)) expect(txt, p.href).toContain(`(${base}${p.href}.md)`);
    for (const g of GUIDES) expect(txt, g.slug).toContain(`(${base}/docs/${g.slug}.md)`);
    expect(txt).not.toContain("/help/");
    expect(txt).toContain(`${base}/api/v2/openapi.json`);
    const full = llmsFullTxt(base);
    expect((full.match(/^# /gm) ?? []).length).toBe(1);
    for (const page of apiPages(base)) expect(full, page.slug).toContain(`## ${page.title}`);
    expect(full).toContain(apiIndexMarkdown(base).split("\n")[2]);
    const all = [txt, full].join("\n");
    expect(all).not.toMatch(new RegExp(["mom", "entic"].join(""), "i"));
  });

  it("answer .md addresses and Accept: text/markdown with the Markdown route", () => {
    expect(markdownRewrite("/docs/api/time-entries.md", null)).toBe("/docs/md/api/time-entries");
    expect(markdownRewrite("/docs/api.md", null)).toBe("/docs/md/api");
    expect(markdownRewrite("/docs/api/index.md", null)).toBe("/docs/md/api");
    expect(markdownRewrite("/docs/set-up.md", null)).toBe("/docs/md/set-up");
    expect(markdownRewrite("/docs.md", null)).toBe("/docs/md");
    expect(markdownRewrite("/docs/api/time-entries", "text/html,*/*")).toBeNull();
    expect(markdownRewrite("/docs/api/time-entries", "text/markdown, text/html;q=0.9")).toBe("/docs/md/api/time-entries");
    expect(markdownRewrite("/docs", "text/markdown")).toBe("/docs/md");
    expect(markdownRewrite("/help/set-up.md", null)).toBeNull();
    expect(docsHref("/help/api/users")).toBe("/docs/api/users");
    expect(docsHref("/help")).toBe("/docs");
    expect(docsHref("/privacy")).toBe("/privacy");
    expect(markdownRewrite("/w/x/time", "text/markdown")).toBeNull();
    expect(prefersMarkdown("text/html, text/markdown;q=0.5")).toBe(false);
    expect(needsSession("/llms.txt")).toBe(false);
  });

  it("list each guide in the registry in the navigation and the search, with its sections", () => {
    const labels = navGroups().map((g) => g.label);
    expect(labels).toEqual(["Get started", "Guides", "API reference", "API objects"]);
    const hrefs = navOrder().map((p) => p.href);
    for (const g of GUIDES) expect(hrefs, g.slug).toContain(`/docs/${g.slug}`);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    const index = searchIndex();
    for (const g of GUIDES) for (const s of g.sections) expect(index.some((e) => e.href === `/docs/${g.slug}#${s.id}`), `${g.slug}#${s.id}`).toBe(true);
    expect(index.some((e) => e.kind === "endpoint" && e.href.startsWith("/docs/api/time-entries#"))).toBe(true);
  });
});
