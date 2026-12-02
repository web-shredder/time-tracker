import { ROUTES, type Route } from "@/domain/harvest-api/routes";
import { GUIDES } from "../_content/guides";
import { apiHref, DOCS, guideHref } from "../docs-paths";
import { apiPages, endpointId, EXAMPLE_BASE, type ApiPage } from "./_content";
import { GUIDES_INDEX, OVERVIEW } from "./_overview";

export { endpointId };

// How the docs at /docs are arranged: the navigation groups and their order, the anchors of
// endpoint sections, the search index and the previous and next links. Content lives in the guides
// registry (../_content/guides.ts), _overview.ts and _content.ts; this file only orders and
// addresses it, so a guide added to the registry appears in the navigation, search, llms.txt and
// the sitemap without a change here.

export type NavKind = "page" | "guide" | "api";
export type NavItem = { kind: NavKind; slug: string; href: string; title: string; description: string };
export type NavGroup = { label: string; items: NavItem[] };

/** The guide that sits under Get started; the other guides are listed under Guides in registry order. */
const START_GUIDES = ["set-up"];
/** API topics first, then the objects by how often an integration uses them. */
const API_TOPICS = ["authentication", "pagination", "rate-limits", "errors", "moving-from-harvest", "ai-agents"];
const API_OBJECTS = ["time-entries", "projects", "clients", "tasks", "users", "user-assignments", "task-assignments", "roles", "billable-rates", "company", "reports", "not-available"];

export const API_INTRO_SLUG = "api";

export function navGroups(base = EXAMPLE_BASE): NavGroup[] {
  const pages = apiPages(base);
  const api = (slug: string): NavItem | null => {
    const p = pages.find((x) => x.slug === slug);
    return p ? { kind: "api", slug: p.slug, href: apiHref(p.slug), title: p.title, description: p.description } : null;
  };
  const guide = (slug: string): NavItem | null => {
    const g = GUIDES.find((x) => x.slug === slug);
    return g ? { kind: "guide", slug: g.slug, href: guideHref(g.slug), title: g.title, description: g.description } : null;
  };
  const known = new Set([...API_TOPICS, ...API_OBJECTS]);
  // An API page the content adds later still gets a place: at the end of the objects.
  const extra = pages.filter((p) => !known.has(p.slug)).map((p) => p.slug);
  const pick = (slugs: string[], f: (s: string) => NavItem | null) => slugs.map(f).filter((x): x is NavItem => x !== null);
  return [
    {
      label: "Get started",
      items: [{ kind: "page", slug: OVERVIEW.slug, href: guideHref(OVERVIEW.slug), title: OVERVIEW.title, description: OVERVIEW.description }, ...pick(START_GUIDES, guide)],
    },
    { label: "Guides", items: pick(GUIDES.map((g) => g.slug).filter((s) => !START_GUIDES.includes(s)), guide) },
    {
      label: "API reference",
      items: [{ kind: "api", slug: API_INTRO_SLUG, href: apiHref(), title: DOCS_COPY.apiIntroTitle, description: DOCS_COPY.apiDescription }, ...pick(API_TOPICS, api)],
    },
    { label: "API objects", items: pick([...API_OBJECTS.filter((s) => s !== "not-available"), ...extra, "not-available"], api) },
  ];
}

/** Every page in navigation order. */
export function navOrder(base = EXAMPLE_BASE): NavItem[] {
  return navGroups(base).flatMap((g) => g.items);
}

export function neighbors(href: string, base = EXAMPLE_BASE): { prev: NavItem | null; next: NavItem | null } {
  const order = navOrder(base);
  const i = order.findIndex((p) => p.href === href);
  return { prev: i > 0 ? order[i - 1] : null, next: i >= 0 && i < order.length - 1 ? order[i + 1] : null };
}

/** The navigation group a page is listed in, for its breadcrumb. */
export function groupOf(href: string, base = EXAMPLE_BASE): string | null {
  return navGroups(base).find((g) => g.items.some((i) => i.href === href))?.label ?? null;
}

export function routesOn(slug: string): Route[] {
  return ROUTES.filter((r) => r.page === slug);
}

export type SearchEntry = {
  kind: "page" | "guide" | "section" | "endpoint";
  title: string;
  /** The page title, for sections and endpoints. */
  page: string;
  href: string;
  method?: Route["method"];
  path?: string;
};

/** Pages, guide sections and endpoints, for the search box in the navigation. */
export function searchIndex(base = EXAMPLE_BASE): SearchEntry[] {
  const pages = navOrder(base);
  const out: SearchEntry[] = pages.map((p) => ({ kind: p.kind === "guide" ? "guide" : "page", title: p.title, page: p.title, href: p.href }));
  for (const p of pages) {
    if (p.kind === "guide") {
      const g = GUIDES.find((x) => x.slug === p.slug);
      for (const s of g?.sections ?? []) out.push({ kind: "section", title: s.title, page: p.title, href: `${p.href}#${s.id}` });
    }
    if (p.kind === "api") {
      for (const r of routesOn(p.slug)) {
        out.push({ kind: "endpoint", title: r.summary, page: p.title, href: `${p.href}#${endpointId(r)}`, method: r.method, path: `/api${r.path}` });
      }
    }
  }
  return out;
}

export function pageBySlug(slug: string, base = EXAMPLE_BASE): ApiPage | null {
  return apiPages(base).find((p) => p.slug === slug) ?? null;
}

export { DOCS, GUIDES_INDEX };

/**
 * The words the docs frame adds around the content: the index pages and the labels. They follow the
 * help pages' wording rules (api-docs.test.tsx).
 */
export const DOCS_COPY = {
  docsTitle: "Docs",
  docsLead: "Set up your workspace, follow a guide for a task in the app, or connect your own scripts to the API.",
  docsDescription: "Set up the time tracker, follow step-by-step guides with screenshots, and read and write your data through the API.",
  entries: [
    { key: "setup", title: "Set up the time tracker", text: "Add your settings, tasks, clients and projects before your team logs time." },
    { key: "guides", title: "Guides", text: "Follow step-by-step instructions with screenshots, such as moving from Harvest or adding your team." },
    { key: "api", title: "API reference", text: "Read and write time, projects and clients from your own scripts. Tools built for the Harvest API work with it." },
    { key: "agents", title: "Use with an AI agent", text: "Give an agent a read-only token and these docs in Markdown, and ask it about your time data." },
  ],
  apiIntroTitle: "Introduction",
  indexTitle: "API reference",
  indexLead: [
    "Read and write time entries, projects, clients and people from your own scripts. The API uses the Harvest API v2 paths and objects, so a tool built for Harvest works after you change its base URL and token.",
    "Each request sends a workspace API token, and each response is JSON.",
  ],
  apiDescription: "Read and write time, projects and clients from your own scripts. Tools built for the Harvest API work with it.",
  quickStartTitle: "Quick start",
  steps: [
    { title: "Create a token", text: "In the app, open **Settings**, **API tokens** and create a token. Copy the token and the account id from that page. The app shows the token once." },
    { title: "Send a request", text: "Set the TOKEN and ACCOUNT_ID environment variables, then run the example. It asks for the person who owns the token." },
    { title: "Read the response", text: "The response is that person's user record. [Users](/docs/api/users) explains each field." },
  ],
  agentTitle: "Use with an AI agent",
  agentText: "Paste these instructions into your agent and give it a read-only token. [Use the API with an AI agent](/docs/api/ai-agents) explains which scopes to choose and how to revoke the token.",
  baseUrl: "Base URL",
  accountId: "Account id",
  accountIdText: "Copy it from **Settings**, **API tokens** and send it in the Harvest-Account-Id header.",
  openApi: "OpenAPI 3.1 document",
  llms: "Docs index for AI agents",
  fromHarvest: "Coming from Harvest",
  fromHarvestText: "[Moving from Harvest](/docs/api/moving-from-harvest) shows what to change in a Harvest integration.",
  differencesTitle: "Endpoints that differ from Harvest",
  differencesText: "These endpoints work, with the differences below. Each endpoint's page repeats its difference.",
  differs: "Differs from Harvest",
  notSupported: "Not supported",
  notSupportedBody: "The note above says what this endpoint returns.",
  returns: "Returns",
  noBody: "No body.",
  onThisPage: "On this page",
  endpoints: "Endpoints",
  guidesTitle: "Guides",
  beforeYouStart: "Before you start",
  trouble: "If something goes wrong",
  enlarge: "Open the screenshot at full size",
} as const;
