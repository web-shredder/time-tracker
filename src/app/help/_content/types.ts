/**
 * The help guides are typed content rendered by one component (GuideView). Text fields take two
 * marks: **bold** for the words on a button or field, exactly as the screen writes them, and
 * [link text](/help/slug) for a link. Nothing else is parsed.
 */

/** A screenshot under public/help, named by its path there, such as "add-your-team/01-team.webp". */
export type HelpImage = { src: string; alt: string };

/** One action the reader takes, then at most one short sentence on what they see. */
export type Step = {
  do: string;
  see?: string;
  image?: HelpImage;
};

/** A titled part of a guide: steps, or a list of terms, or two columns of items. */
export type Section = {
  id: string;
  title: string;
  /** Plain paragraphs before the steps. A note starts with "Note:". */
  before?: string[];
  steps?: Step[];
  /** Terms with one line each, such as the roles. */
  terms?: { term: string; text: string }[];
  /** Two lists side by side, such as what an import brings over and what it does not. */
  columns?: { title: string; items: string[] }[];
  /** Plain paragraphs after the steps. */
  after?: string[];
};

export type Guide = {
  slug: string;
  title: string;
  /** One sentence for the index and the page description. */
  description: string;
  /** The opening sentence: what the reader has at the end and how long it takes. */
  lead: string;
  before: string[];
  sections: Section[];
  /** "If something goes wrong": the problem as the reader sees it, and the fix. */
  trouble: { problem: string; fix: string }[];
};
