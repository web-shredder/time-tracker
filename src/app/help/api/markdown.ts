import { brand } from "@/brand/config";
import { OBJECTS, type Field, type ObjectName } from "@/domain/harvest-api/fields";
import type { Param, Route } from "@/domain/harvest-api/routes";
import { GUIDES } from "../_content/guides";
import { apiHref, DOCS, docsHref, guideHref, mdHref } from "../docs-paths";
import type { Guide } from "../_content/types";
import { agentPrompt, apiPages, exampleResponse, objectsOn, type ApiPage, type Block } from "./_content";
import { DOCS_COPY, endpointId, navGroups, navOrder, routesOn } from "./_nav";
import { GUIDES_INDEX, OVERVIEW } from "./_overview";
import { samplesFor } from "./samples";

// The docs as Markdown, for AI agents and people who want plain text: each page under /docs at its
// address plus .md, /llms.txt (an index of those addresses) and /llms-full.txt (the whole
// reference and the guides in one document). Built from the same content, route table and field
// list as the HTML pages, so the two cannot disagree (api-docs.test.tsx checks it).

export { mdHref };

/** Content marks are Markdown already; links to docs pages become absolute links to their Markdown. */
function inline(text: string, base: string): string {
  return text.replace(/\]\((\/[^)\s#]*)(#[^)\s]*)?\)/g, (_m, raw: string, hash: string | undefined) => {
    const path = docsHref(raw);
    return path.startsWith(DOCS) ? `](${base}${mdHref(path)}${hash ?? ""})` : `](${base}${path}${hash ?? ""})`;
  });
}

function cell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

/** A Markdown table with its columns padded to one width, so it also reads as plain text. */
export function mdTable(head: string[], rows: string[][]): string {
  const all = [head, ...rows].map((r) => r.map(cell));
  const widths = head.map((_h, i) => Math.max(3, ...all.map((r) => (r[i] ?? "").length)));
  const line = (r: string[]) => `| ${r.map((c, i) => (c ?? "").padEnd(widths[i])).join(" | ")} |`;
  return [line(all[0]), `| ${widths.map((w) => "-".repeat(w)).join(" | ")} |`, ...all.slice(1).map(line)].join("\n");
}

function fence(code: string, lang: string): string {
  const ticks = code.includes("```") ? "````" : "```";
  return `${ticks}${lang}\n${code}\n${ticks}`;
}

function blockMd(b: Block, base: string): string {
  if (b.kind === "p") return inline(b.text, base);
  if (b.kind === "list") return b.items.map((i) => `- ${inline(i, base)}`).join("\n");
  if (b.kind === "code") {
    const t = b.text.trimStart();
    return fence(b.text, t.startsWith("curl") ? "bash" : t.startsWith("{") ? "json" : "text");
  }
  return mdTable(b.head, b.rows.map((r) => r.map((c) => inline(c, base))));
}

function code(text: string): string {
  return `\`${text}\``;
}

export function typeText(f: Pick<Field, "type" | "nullable">): string {
  const t = f.type;
  const base = typeof t === "string" ? t : "object" in t ? `object (${t.object})` : `array of ${t.array}`;
  return f.nullable ? `${base} or null` : base;
}

function paramRows(params: Param[]): string[][] {
  return params.map((p) => [code(p.name), p.type, p.required ? "yes" : "no", p.text]);
}

const SUPPORT: Record<Route["support"], string> = {
  supported: "Supported.",
  differences: "Supported with differences.",
  not_supported: "Not supported.",
};

function returnsText(route: Route): string {
  const r = route.response;
  if (r.kind === "object") return `${route.status} with a ${r.object.replace(/_/g, " ")} object.`;
  if (r.kind === "list") return `${route.status} with a page of ${r.object.replace(/_/g, " ")} objects under ${code(r.key)}.`;
  return `${route.status} with no body.`;
}

export function endpointMarkdown(route: Route, base: string): string {
  const out = [`## ${route.summary}`, "", code(`${route.method} /api${route.path}`), "", `${SUPPORT[route.support]} Scope: ${code(route.scope)}.`];
  for (const n of route.notes ?? []) out.push("", n);
  if (route.query?.length) out.push("", "Query parameters:", "", mdTable(["Name", "Type", "Required", "Description"], paramRows(route.query)));
  if (route.body?.length) out.push("", "Body, as JSON or form fields:", "", mdTable(["Name", "Type", "Required", "Description"], paramRows(route.body)));
  out.push("", `Returns ${returnsText(route)}`);
  out.push("", "Example request:", "", fence(samplesFor(route, base).curl, "bash"));
  const example = exampleResponse(route, base);
  if (example) out.push("", `Example response, status ${route.status}:`, "", fence(example, "json"));
  return out.join("\n");
}

export function objectMarkdown(name: ObjectName): string {
  return [`## The ${name.replace(/_/g, " ")} object`, "", mdTable(["Field", "Type", "Description"], OBJECTS[name].map((f) => [code(f.name), typeText(f), f.note ? `${f.text} ${f.note}` : f.text]))].join("\n");
}

function titleBlock(title: string, summary: string, base: string, path: string): string {
  return [`# ${title}`, "", summary, "", `HTML version: ${base}${path}`].join("\n");
}

export function apiPageMarkdown(page: ApiPage, base: string): string {
  const path = page.slug === OVERVIEW.slug ? guideHref(page.slug) : apiHref(page.slug);
  if (!page.routes) {
    const out = [titleBlock(page.title, page.description, base, path)];
    for (const s of page.sections) out.push(`## ${s.title}\n\n${s.blocks.map((b) => blockMd(b, base)).join("\n\n")}`);
    if (page.slug === "moving-from-harvest") out.push(differencesMarkdown());
    return `${out.join("\n\n")}\n`;
  }
  const about = page.sections.find((s) => s.id === "about");
  const summary = [page.description, ...(about?.blocks ?? []).map((b) => blockMd(b, base))].join(" ");
  const routes = routesOn(page.slug);
  const out = [titleBlock(page.title, summary, base, path)];
  out.push(`## ${DOCS_COPY.endpoints}\n\n${routes.map((r) => `- ${code(`${r.method} /api${r.path}`)}: [${r.summary}](${base}${path}#${endpointId(r)})`).join("\n")}`);
  for (const r of routes) out.push(endpointMarkdown(r, base));
  for (const name of objectsOn(page.slug)) out.push(objectMarkdown(name));
  return `${out.join("\n\n")}\n`;
}

/** Each endpoint that works with differences, with what differs. */
export function differingRoutes(): Route[] {
  return apiPages()
    .filter((p) => p.routes)
    .flatMap((p) => routesOn(p.slug))
    .filter((r) => r.support === "differences" && r.notes?.length);
}

function differencesMarkdown(): string {
  return [`## ${DOCS_COPY.differencesTitle}`, "", DOCS_COPY.differencesText, "", mdTable(["Endpoint", "What differs"], differingRoutes().map((r) => [code(`${r.method} /api${r.path}`), r.notes!.join(" ")]))].join("\n");
}

function usersMe(): Route {
  return routesOn("users").find((r) => r.path === "/v2/users/me")!;
}

export function apiIndexMarkdown(base: string): string {
  const out = [titleBlock(DOCS_COPY.indexTitle, DOCS_COPY.indexLead.join(" "), base, apiHref())];
  out.push(
    [
      `- ${DOCS_COPY.baseUrl}: ${code(`${base}/api/v2`)}`,
      `- ${DOCS_COPY.accountId}: ${inline(DOCS_COPY.accountIdText, base)}`,
      `- ${DOCS_COPY.openApi}: ${base}/api/v2/openapi.json`,
      `- ${DOCS_COPY.llms}: ${base}/llms.txt`,
    ].join("\n"),
  );
  const me = usersMe();
  out.push(
    `## ${DOCS_COPY.quickStartTitle}\n\n${DOCS_COPY.steps
      .map((s, i) => `${i + 1}. ${s.title}. ${inline(s.text, base)}`)
      .join("\n")}\n\n${fence(samplesFor(me, base).curl, "bash")}\n\n${fence(exampleResponse(me, base) ?? "{}", "json")}`,
  );
  out.push(`## ${DOCS_COPY.agentTitle}\n\n${inline(DOCS_COPY.agentText, base)}\n\n${fence(agentPrompt(base), "text")}`);
  const api = navGroups(base).filter((g) => g.items.some((i) => i.kind === "api"));
  for (const g of api) {
    out.push(`## ${g.label}\n\n${g.items.filter((i) => i.href !== apiHref()).map((i) => `- [${i.title}](${base}${mdHref(i.href)}): ${i.description}`).join("\n")}`);
  }
  return `${out.join("\n\n")}\n`;
}

export function guideMarkdown(g: Guide, base: string): string {
  const out = [titleBlock(g.title, `${g.description} ${inline(g.lead, base)}`, base, guideHref(g.slug))];
  if (g.before.length) out.push(`## ${DOCS_COPY.beforeYouStart}\n\n${g.before.map((b) => `- ${inline(b, base)}`).join("\n")}`);
  for (const s of g.sections) {
    const parts = [`## ${s.title}`];
    for (const b of s.before ?? []) parts.push(inline(b, base));
    if (s.steps?.length) {
      parts.push(
        s.steps
          .map((st, i) => {
            const lines = [`${i + 1}. ${inline(st.do, base)}`];
            if (st.see) lines.push(`   ${inline(st.see, base)}`);
            if (st.image) lines.push(`   ![${st.image.alt}](${base}/help/${st.image.src})`);
            return lines.join("\n");
          })
          .join("\n"),
      );
    }
    if (s.terms?.length) parts.push(s.terms.map((t) => `- **${t.term}**: ${inline(t.text, base)}`).join("\n"));
    for (const c of s.columns ?? []) parts.push(`${c.title}:\n\n${c.items.map((i) => `- ${inline(i, base)}`).join("\n")}`);
    for (const a of s.after ?? []) parts.push(inline(a, base));
    out.push(parts.join("\n\n"));
  }
  if (g.trouble.length) out.push(`## ${DOCS_COPY.trouble}\n\n${g.trouble.map((t) => `- ${inline(t.problem, base)} ${inline(t.fix, base)}`).join("\n")}`);
  return `${out.join("\n\n")}\n`;
}

/** A list of links to the Markdown of a navigation group's pages. */
function linkList(items: { title: string; href: string; description: string }[], base: string): string {
  return items.map((i) => `- [${i.title}](${base}${mdHref(i.href)}): ${i.description}`).join("\n");
}

export function docsIndexMarkdown(base: string): string {
  const out = [titleBlock(`${brand.name} ${DOCS_COPY.docsTitle.toLowerCase()}`, DOCS_COPY.docsLead, base, DOCS)];
  for (const g of navGroups(base)) out.push(`## ${g.label}\n\n${linkList(g.items, base)}`);
  out.push(`## For AI agents\n\n- [llms.txt](${base}/llms.txt): The docs index for AI agents.\n- [OpenAPI 3.1 document](${base}/api/v2/openapi.json): The API's endpoints, parameters and objects as JSON.`);
  return `${out.join("\n\n")}\n`;
}

export function guidesIndexMarkdown(base: string): string {
  const guides = navOrder(base).filter((i) => i.kind === "guide");
  return `${titleBlock(GUIDES_INDEX.title, GUIDES_INDEX.description, base, guideHref(GUIDES_INDEX.slug))}\n\n${linkList(guides, base)}\n`;
}

/** The Markdown for a path under /docs/md: [] is the docs index, ["api"] the API index. */
export function markdownFor(path: string[], base: string): string | null {
  if (path.length === 0) return docsIndexMarkdown(base);
  if (path[0] === "api") {
    if (path.length === 1) return apiIndexMarkdown(base);
    if (path.length !== 2) return null;
    const page = apiPages(base).find((p) => p.slug === path[1]);
    return page ? apiPageMarkdown(page, base) : null;
  }
  if (path.length !== 1) return null;
  if (path[0] === OVERVIEW.slug) return apiPageMarkdown(OVERVIEW, base);
  if (path[0] === GUIDES_INDEX.slug) return guidesIndexMarkdown(base);
  const g = GUIDES.find((x) => x.slug === path[0]);
  return g ? guideMarkdown(g, base) : null;
}

/** Every path markdownFor answers, for prerendering. */
export function markdownPaths(): string[][] {
  return [[], [OVERVIEW.slug], [GUIDES_INDEX.slug], ["api"], ...apiPages().map((p) => ["api", p.slug]), ...GUIDES.map((g) => [g.slug])];
}

export function llmsTxt(base: string): string {
  const groups = navGroups(base);
  const lines = [
    `# ${brand.name}`,
    "",
    `> ${brand.name} tracks an agency team's time against clients and projects. Scripts and AI agents read and write that data through the API at ${base}/api/v2, which uses the Harvest API v2 paths and objects. Each request sends a workspace API token in the Authorization header and the account id in the Harvest-Account-Id header.`,
    "",
    "Each link below opens a page in Markdown. The same page in HTML has the same address without .md.",
    "",
    "## Docs",
    "",
    `- [${DOCS_COPY.docsTitle}](${base}${mdHref(DOCS)}): ${DOCS_COPY.docsDescription}`,
    linkList(groups[0].items, base),
    "",
    "## Guides",
    "",
    linkList(groups[1].items, base),
    "",
    "## API reference",
    "",
    linkList(groups.slice(2).flatMap((g) => g.items), base),
    "",
    "## OpenAPI",
    "",
    `- [OpenAPI 3.1 document](${base}/api/v2/openapi.json): The API's endpoints, parameters and response objects as JSON.`,
    "",
    "## Optional",
    "",
    `- [Full docs in one file](${base}/llms-full.txt): The guides and the API reference as one Markdown document.`,
    "",
  ];
  return lines.join("\n");
}

export function llmsFullTxt(base: string): string {
  const pages = navOrder(base).map((i) => markdownFor(i.href.slice(DOCS.length + 1).split("/"), base) ?? "");
  // Each page's headings drop one level, so the document has one H1.
  const demote = (md: string) => md.replace(/^(#{1,5}) /gm, "#$1 ");
  return [`# ${brand.name} docs`, "", `The ${brand.name} guides and API reference. Source: ${base}/llms.txt`, "", ...pages.map(demote)].join("\n");
}
