// Keyword rules that sort the entries of an old, mixed task into the standard tasks by their note.
//
// A standardization plan lists, for each old task, the rules to try in order; the first rule whose
// pattern matches the note wins, and an entry no rule matches goes to the old task's default.
// Each pattern matches whole words, case-insensitive. Patterns name kinds of work only, never a
// client or a person.

export type RuleId =
  | "local"
  | "planning"
  | "onPage"
  | "publishing"
  | "technical"
  | "research"
  | "analytics"
  | "reporting"
  | "writing"
  | "website"
  | "strategy"
  | "teamMeeting"
  | "meeting"
  | "message"
  | "projectManagement"
  | "hiring"
  | "sales"
  | "marketing"
  | "training"
  | "product"
  | "holiday"
  | "sick"
  | "otherLeave";

export type KeywordRule = {
  id: RuleId;
  /** The standard task key an entry goes to when the pattern matches. */
  target: string;
  pattern: RegExp;
  /** What the rule matches, in words, for the plan's report. */
  matches: string;
};

const words = (...alternatives: string[]) => new RegExp(`\\b(?:${alternatives.join("|")})\\b`, "i");

export const RULES: Record<RuleId, KeywordRule> = {
  local: {
    id: "local",
    target: "local-listings",
    pattern: words("gbp", "uberall", "google business", "business profiles?", "yext", "bing places", "apple business", "local listings?", "listings? management"),
    matches: "Google Business Profile, listing tools",
  },
  planning: {
    id: "planning",
    target: "content-planning",
    pattern: words("briefs?", "content planner", "content plan", "content calendar", "editorial calendar", "topics?"),
    matches: "briefs, topics, content calendar or planner",
  },
  onPage: {
    id: "onPage",
    target: "on-page-optimization",
    pattern: words(
      "meta",
      "metas",
      "meta descriptions?",
      "title tags?",
      "page titles?",
      "h1s?",
      "h2s?",
      "headings?",
      "interlink(?:ing|s)?",
      "internal links?",
      "internal linking",
      "alt text",
      "alts?",
      "image alts?",
      "slugs?",
      "optimi[sz](?:e|ed|es|ing|ation|ations)",
    ),
    matches: "meta, titles, headings, internal links, alt text, slugs, optimizing",
  },
  publishing: {
    id: "publishing",
    target: "content-writing",
    pattern: words("publish(?:ed|es|ing)?", "blogs?", "blog posts?", "articles?", "copy", "copywriting"),
    matches: "publishing, blogs, articles, copy",
  },
  technical: {
    id: "technical",
    target: "technical-seo",
    pattern: words(
      "redirects?",
      "301s?",
      "404s?",
      "canonicals?",
      "crawl(?:s|ed|ing)?",
      "screaming frog",
      "index(?:ing|ed|ation)",
      "noindex",
      "sitemaps?",
      "robots\\.txt",
      "page ?speed",
      "core web vitals",
      "schema",
      "structured data",
      "technical (?:audit|check|seo|issues?)",
      "tech check",
      "site audit",
      "hreflang",
      "migration",
    ),
    matches: "redirects, 404s, crawls, indexing, sitemaps, schema, technical audits, speed",
  },
  research: {
    id: "research",
    target: "research-and-audits",
    pattern: words(
      "keyword research",
      "keywords?",
      "competitors?",
      "competitive",
      "content audit",
      "audit(?:s|ed|ing)?",
      "serps?",
      "gap analysis",
      "discovery",
      "prompt research",
    ),
    matches: "keywords, competitors, audits, SERPs, discovery",
  },
  analytics: {
    id: "analytics",
    target: "analytics-setup",
    pattern: words(
      "gtm",
      "tag manager",
      "(?<!(?:rank|keyword|position) )tracking",
      "supermetrics",
      "bigquery",
      "data blends?",
      "blends?",
      "custom dimensions?",
      "dimensions",
      "data sources?",
    ),
    matches: "Tag Manager, tracking setup, Supermetrics, data blends, dimensions",
  },
  reporting: {
    id: "reporting",
    target: "reporting-and-analysis",
    pattern: words("report(?:s|ing)?", "dashboards?", "rank tracking", "performance", "traffic", "analy[sz](?:is|e|ed|ing)"),
    matches: "reports, dashboards, performance, traffic, analysis",
  },
  writing: {
    id: "writing",
    target: "content-writing",
    pattern: words("writ(?:e|es|ing|ten)", "wrote", "drafts?", "drafted", "drafting", "edit(?:s|ed|ing)?", "proofread(?:ing)?", "revis(?:e|ed|ions?)", "social"),
    matches: "writing, drafts, editing, revisions, social posts",
  },
  website: {
    id: "website",
    target: "website-build",
    pattern: words("webflow", "develop(?:ment|ing|ed)?", "design(?:s|ed|ing)?", "figma", "wireframes?", "mock-?ups?", "staging", "css", "interactions?", "styling"),
    matches: "Webflow, development, design, Figma, wireframes, staging",
  },
  strategy: {
    id: "strategy",
    target: "account-strategy",
    pattern: words("strateg(?:y|ic|ies)", "roadmaps?", "recommendations?", "exec(?:utive)? summary"),
    matches: "strategy, roadmap, recommendations",
  },
  teamMeeting: {
    id: "teamMeeting",
    target: "project-management",
    pattern: words("internal", "team (?:meeting|sync|call|huddle)", "1:1", "1 on 1", "one[- ]on[- ]one", "huddle"),
    matches: "internal or team meetings, one-on-ones",
  },
  meeting: {
    id: "meeting",
    target: "client-meetings",
    // "A <> B" and "A x B" are how calendar invites name a meeting between two companies.
    pattern: new RegExp(
      `${words("meetings?", "mtg", "calls?", "sync", "kick-?off", "stand-?up", "check-?in", "zoom", "workshop", "agenda").source}|\\S <> \\S|\\w x \\w`,
      "i",
    ),
    matches: "meetings, calls, syncs, kickoffs, agendas",
  },
  message: {
    id: "message",
    target: "client-communication",
    pattern: words("emails?", "emailed", "slack", "replied", "repl(?:y|ies)", "respond(?:ed|ing)?", "messag(?:e|es|ed|ing)", "correspondence"),
    matches: "email, Slack, replies, messages",
  },
  projectManagement: {
    id: "projectManagement",
    target: "project-management",
    pattern: words("asana", "trackers?", "timelines?", "to-?do", "priorit(?:y|ies|ize|izing)", "logging hours", "harvest", "production tracker"),
    matches: "Asana, trackers, timelines, to-do lists, logging hours",
  },
  hiring: {
    id: "hiring",
    target: "hiring",
    pattern: words("candidates?", "interview(?:s|ed|ing)?", "hiring", "job post(?:ing)?s?", "recruit(?:ing|er)?", "onboarding"),
    matches: "candidates, interviews, job posts, recruiting",
  },
  sales: {
    id: "sales",
    target: "sales-and-proposals",
    pattern: words("proposals?", "sow", "statement of work", "estimates?", "quote", "prospects?", "pipeline", "sales"),
    matches: "proposals, statements of work, estimates, prospects",
  },
  marketing: {
    id: "marketing",
    target: "marketing",
    pattern: words("whitepaper", "webinar", "newsletter", "linkedin", "our website", "(?:the )?agency(?:'s)? (?:website|blog|homepage)", "case stud(?:y|ies)"),
    matches: "whitepapers, webinars, newsletters, our own website",
  },
  training: {
    id: "training",
    target: "training-and-learning",
    pattern: words("training", "course", "certification", "learning", "webinar", "seo news", "news and updates", "reading"),
    matches: "training, courses, certifications, industry news",
  },
  product: {
    id: "product",
    target: "product-and-tools",
    pattern: words("script", "automation", "internal tool", "python"),
    matches: "scripts, automations, internal tools",
  },
  holiday: {
    id: "holiday",
    target: "holiday",
    pattern: words(
      "holidays?",
      "christmas",
      "thanksgiving",
      "new year'?s?",
      "memorial day",
      "labor day",
      "juneteenth",
      "4th of july",
      "fourth of july",
      "independence day",
      "mlk",
      "office closed",
      "winter break",
      "good friday",
      "easter",
    ),
    matches: "named holidays, office closed",
  },
  sick: {
    id: "sick",
    target: "sick",
    pattern: words("sick", "ill", "illness", "doctor", "doc", "dentist", "dental", "medical", "surgery", "covid", "flu", "migraine"),
    matches: "sick, illness, doctor, dentist",
  },
  otherLeave: {
    id: "otherLeave",
    target: "other-leave",
    pattern: words("bereavement", "funeral", "jury", "parental", "maternity", "paternity", "summer hours", "leave of absence"),
    matches: "bereavement, jury duty, parental leave, summer hours",
  },
};

/** The first rule in ids whose pattern matches the note, or null. */
export function matchRule(note: string, ids: readonly RuleId[]): KeywordRule | null {
  const text = note.replace(/\s+/g, " ");
  if (!text.trim()) return null;
  for (const id of ids) {
    const rule = RULES[id];
    if (rule.pattern.test(text)) return rule;
  }
  return null;
}
