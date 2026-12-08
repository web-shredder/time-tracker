// Suggests the standard task an imported task's entries should move to, from the task's name.
//
// Deterministic and local: no model call. The candidates are the workspace's own active standard
// tasks of one kind (client work, internal, time off), read from the database with their names
// and descriptions, so any list works: a template (templates.ts), a renamed task or an added one.
// For one imported task name the suggestion is, in order:
//   1. a candidate with the same name, ignoring case, spaces and punctuation;
//   2. a concept from CONCEPTS whose phrase is in the name as whole words (longest phrase first):
//      the first of the concept's target names, for that kind, that the candidates have;
//   3. the candidate whose name shares the most words (or word starts) with the name, when they
//      share at least half of the shorter name;
//   4. the candidate whose description shares the most words of four letters or more with the
//      name, when it shares at least one;
//   5. the kind's broadest task (FALLBACK names, first one present), marked as no close match,
//      so the screen asks the owner to look.

import type { TaskKind } from "./standard";

export type Candidate = { id: string; name: string; description?: string | null };

export type Suggestion = {
  /** The chosen candidate's id. */
  id: string;
  via: "name" | "synonym" | "similar" | "description" | "fallback";
  /** The phrase that matched, for "synonym". */
  matched?: string;
};

/**
 * A kind of work: the phrases that name it in task names, and for each kind of project the
 * standard task names that hold it, best first. Names from several lists may appear; a list
 * without a name skips it. Phrases name kinds of work only, never a client or a person.
 */
export type Concept = { phrases: string[] } & Partial<Record<TaskKind, string[]>>;

export const CONCEPTS: Record<string, Concept> = {
  // Time off
  vacation: { phrases: ["pto", "paid time off", "time off", "vacation", "personal day", "personal time"], time_off: ["Vacation"], internal: ["Admin and operations"] },
  holiday: { phrases: ["holiday", "holidays", "company holiday"], time_off: ["Holiday"] },
  sick: { phrases: ["sick", "sick day", "illness", "medical", "doctor"], time_off: ["Sick"] },
  leave: { phrases: ["leave", "bereavement", "jury duty", "parental leave", "maternity", "paternity"], time_off: ["Other leave"] },
  // Running the account and the agency
  meetings: {
    phrases: ["meeting", "meetings", "call", "calls", "check in", "kickoff", "kick off"],
    client: ["Client meetings"],
    internal: ["Internal meetings"],
  },
  teamSync: { phrases: ["standup", "stand up", "team meeting", "one on one", "1 on 1", "sync"], client: ["Project management"], internal: ["Internal meetings"] },
  communication: {
    phrases: ["email", "emails", "communication", "communications", "correspondence", "slack"],
    client: ["Client communication"],
    internal: ["Admin and operations"],
  },
  projectManagement: {
    phrases: ["project management", "account management", "pm", "coordination", "admin", "administration", "administrative", "general"],
    client: ["Project management"],
    internal: ["Admin and operations"],
  },
  operations: { phrases: ["operations", "billing", "invoicing", "timesheets", "non billable", "bookkeeping"], internal: ["Admin and operations"], client: ["Project management"] },
  // Plan
  strategy: { phrases: ["strategy", "consulting", "roadmap", "planning session"], client: ["Account strategy"], internal: ["Admin and operations"] },
  research: {
    phrases: ["research", "audit", "audits", "keyword research", "discovery", "competitor", "competitive analysis", "audience research"],
    client: ["Research and audits"],
    internal: ["Training and learning"],
  },
  contentPlanning: {
    phrases: ["content strategy", "content planning", "content calendar", "editorial", "brief", "briefs"],
    client: ["Content planning", "Ad creative and copy"],
    internal: ["Marketing"],
  },
  mediaPlanning: {
    phrases: ["media planning", "media plan", "media buying", "budget planning", "forecast", "forecasting", "flighting", "channel mix"],
    client: ["Media planning", "Account strategy"],
  },
  // Create
  writing: {
    phrases: ["writing", "copywriting", "copy", "content", "content creation", "blog", "editing", "article", "articles"],
    client: ["Content writing", "Ad creative and copy"],
    internal: ["Marketing"],
  },
  creative: {
    phrases: ["creative", "ad creative", "ad copy", "ads copy", "graphics", "banner", "banners", "display creative", "video editing"],
    client: ["Ad creative and copy", "Content writing", "Website build"],
    internal: ["Marketing"],
  },
  website: {
    phrases: ["design", "web design", "development", "web development", "dev", "website", "web", "build", "wordpress", "webflow", "qa"],
    client: ["Website build", "Landing pages"],
    internal: ["Product and tools"],
  },
  landingPages: { phrases: ["landing page", "landing pages", "lp", "cro", "conversion rate optimization"], client: ["Landing pages", "Website build", "On-page optimization"] },
  campaignBuild: {
    phrases: ["campaign build", "campaign setup", "campaign set up", "build out", "buildout", "launch", "targeting", "audiences", "account setup"],
    client: ["Campaign build", "Website build"],
  },
  feeds: {
    phrases: ["feed", "feeds", "product feed", "catalog", "catalogs", "shopping", "merchant center", "gmc", "pmax", "performance max"],
    client: ["Feeds and catalogs", "Campaign management", "Technical SEO"],
  },
  // Optimize
  onPage: {
    phrases: ["on page", "onpage", "seo", "meta", "internal linking", "optimization", "optimisation"],
    client: ["On-page optimization", "Campaign management"],
    internal: ["Marketing"],
  },
  technical: {
    phrases: ["technical", "technical seo", "tech seo", "crawl", "schema", "page speed", "redirects", "site migration"],
    client: ["Technical SEO", "Tracking setup"],
  },
  local: {
    phrases: ["local", "local seo", "gbp", "google business profile", "listings", "citations", "reviews"],
    client: ["Local listings", "Campaign management"],
  },
  campaignManagement: {
    phrases: [
      "ppc",
      "sem",
      "paid search",
      "paid social",
      "paid media",
      "google ads",
      "adwords",
      "microsoft ads",
      "bing ads",
      "meta",
      "meta ads",
      "facebook ads",
      "facebook",
      "instagram ads",
      "linkedin ads",
      "tiktok ads",
      "programmatic",
      "display",
      "youtube ads",
      "campaign management",
      "campaign optimization",
      "account optimization",
      "bidding",
      "bids",
      "bid management",
      "pacing",
      "budget management",
      "negatives",
      "negative keywords",
      "placements",
      "optimizations",
    ],
    client: ["Campaign management", "On-page optimization"],
  },
  testing: {
    phrases: ["testing", "test", "tests", "ab test", "a b test", "experiment", "experiments", "split test"],
    client: ["Testing", "Campaign management", "On-page optimization"],
  },
  // Implement
  contentManagement: {
    phrases: ["content management", "cms", "publishing", "publish", "content upload", "content uploads", "uploads", "uploading", "posting", "social posting", "youtube"],
    client: ["Content management", "Content writing", "Ad creative and copy"],
    internal: ["Marketing"],
  },
  technicalImplementation: {
    phrases: ["implementation", "technical implementation", "implement", "technical fixes", "fixes", "dev fixes"],
    client: ["Technical implementation", "Technical SEO", "Website build", "Campaign build"],
    internal: ["Product and tools"],
  },
  // Measure
  tracking: {
    phrases: [
      "analytics",
      "tracking",
      "conversion tracking",
      "tag manager",
      "gtm",
      "ga4",
      "pixel",
      "pixels",
      "capi",
      "conversions api",
      "offline conversions",
      "tags",
      "tagging",
    ],
    client: ["Analytics setup", "Tracking setup"],
    internal: ["Product and tools"],
  },
  reporting: {
    phrases: ["reporting", "report", "reports", "analysis", "dashboard", "dashboards", "insights"],
    client: ["Reporting and analysis"],
    internal: ["Admin and operations"],
  },
  // Internal
  sales: {
    phrases: ["sales", "proposal", "proposals", "business development", "biz dev", "bd", "new business", "prospecting", "pitch", "pitches"],
    internal: ["Sales and proposals"],
    client: ["Account strategy"],
  },
  marketing: { phrases: ["marketing", "social", "social media"], internal: ["Marketing"], client: ["Content writing", "Ad creative and copy"] },
  training: {
    phrases: ["training", "learning", "education", "professional development", "conference", "certification", "certifications"],
    internal: ["Training and learning"],
    client: ["Client meetings"],
  },
  tools: { phrases: ["tools", "product", "automation", "automations", "internal tools"], internal: ["Product and tools"], client: ["Tracking setup", "Analytics setup"] },
  hiring: {
    phrases: ["hiring", "recruiting", "recruitment", "interview", "interviews", "onboarding"],
    internal: ["Hiring"],
    client: ["Project management"],
  },
};

/** The broadest task of each kind, best first, when nothing matches. */
export const FALLBACK: Record<TaskKind, string[]> = {
  client: ["Project management", "Account strategy"],
  internal: ["Admin and operations"],
  time_off: ["Other leave", "Vacation"],
};

/** Lowercase words: "&" as "and", other punctuation as spaces. */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

const STOP = new Set(["and", "the", "of", "for", "to", "a", "an", "with", "on", "in", "use", "or", "other", "work"]);

function words(text: string): string[] {
  return normalize(text)
    .split(" ")
    .filter((w) => w && !STOP.has(w));
}

const sameWord = (x: string, y: string) => x === y || (x.length >= 4 && y.startsWith(x)) || (y.length >= 4 && x.startsWith(y));

/** Words of a that are in b, counting a word that starts another (four letters or more) as shared. */
function overlap(a: string[], b: string[]): number {
  return a.filter((x) => b.some((y) => sameWord(x, y))).length;
}

function hasPhrase(text: string, phrase: string): boolean {
  return ` ${text} `.includes(` ${phrase} `);
}

/** Every phrase of every concept, longest first, then in table order, so results never vary. */
const PHRASES = Object.entries(CONCEPTS)
  .flatMap(([concept, c], ci) => c.phrases.map((p, pi) => ({ phrase: normalize(p), concept, order: ci * 1000 + pi })))
  .sort((a, b) => b.phrase.split(" ").length - a.phrase.split(" ").length || b.phrase.length - a.phrase.length || a.order - b.order);

/** The standard task the entries of an imported task named taskName should move to, for kind. */
export function suggestTask(taskName: string, kind: TaskKind, candidates: Candidate[]): Suggestion | null {
  if (candidates.length === 0) return null;
  const text = normalize(taskName);
  const byName = new Map(candidates.map((c) => [normalize(c.name), c]));

  const same = byName.get(text);
  if (same) return { id: same.id, via: "name" };

  for (const p of PHRASES) {
    if (!hasPhrase(text, p.phrase)) continue;
    for (const target of CONCEPTS[p.concept][kind] ?? []) {
      const c = byName.get(normalize(target));
      if (c) return { id: c.id, via: "synonym", matched: p.phrase };
    }
  }

  const mine = words(taskName);
  let best: { id: string; score: number } | null = null;
  for (const c of candidates) {
    const theirs = words(c.name);
    const shared = overlap(mine, theirs);
    const score = shared / (Math.min(mine.length, theirs.length) || 1);
    if (shared > 0 && score >= 0.5 && (!best || score > best.score)) best = { id: c.id, score };
  }
  if (best) return { id: best.id, via: "similar" };

  const long = mine.filter((w) => w.length >= 4);
  let byDescription: { id: string; score: number } | null = null;
  for (const c of candidates) {
    const score = overlap(long, words(c.description ?? ""));
    if (score > 0 && (!byDescription || score > byDescription.score)) byDescription = { id: c.id, score };
  }
  if (byDescription) return { id: byDescription.id, via: "description" };

  const fallback = FALLBACK[kind].map((n) => byName.get(normalize(n))).find(Boolean) ?? candidates[0];
  return { id: fallback.id, via: "fallback" };
}
