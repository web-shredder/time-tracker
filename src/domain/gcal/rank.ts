/**
 * Orders the project picker for a calendar event that has no remembered assignment, and says
 * which project to preselect. Signals, strongest first: an attendee's email domain is the
 * client's website domain (or a subdomain of it); the client's name appears in the title as a
 * whole word; the project's name appears in the title as a whole word; the person logged to the
 * project recently. A project is preselected only when exactly one client has one of the two
 * strong signals and one of its projects scores above the others.
 */

export type RankProject = {
  id: string;
  name: string;
  clientName: string;
  /** clients.website_domain, or null. */
  clientDomain: string | null;
  /** 0 for the person's most recent project, 1 for the next, and so on; null when not recent. */
  recentRank: number | null;
  /**
   * False for internal and time off projects: a client's domain or name in an event says the
   * event is client work, so those signals do not point at them.
   */
  clientWork?: boolean;
};

export type RankResult = { ids: string[]; strong: string | null };

const DOMAIN_SCORE = 1000;
const CLIENT_NAME_SCORE = 800;
const PROJECT_NAME_SCORE = 100;
const RECENT_SCORE = 50;
/** Client names shorter than this match too many titles by accident. */
const MIN_NAME = 3;

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function wholeWord(haystack: string, needle: string): boolean {
  const n = needle.trim();
  if (n.length < MIN_NAME) return false;
  return new RegExp(`(?<![\\p{L}\\p{N}])${escape(n)}(?![\\p{L}\\p{N}])`, "iu").test(haystack);
}

function bareDomain(domain: string): string {
  return domain.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "");
}

function domainMatch(attendeeDomain: string, clientDomain: string): boolean {
  const a = bareDomain(attendeeDomain);
  const c = bareDomain(clientDomain);
  return c !== "" && (a === c || a.endsWith(`.${c}`));
}

export function rankProjects(event: { title: string; attendeeDomains: string[] }, projects: RankProject[]): RankResult {
  const strongClients = new Set<string>();
  const scored = projects.map((p, index) => {
    let score = 0;
    let strong = false;
    const clientWork = p.clientWork !== false;
    if (clientWork && p.clientDomain && event.attendeeDomains.some((d) => domainMatch(d, p.clientDomain!))) {
      score += DOMAIN_SCORE;
      strong = true;
    }
    if (clientWork && wholeWord(event.title, p.clientName)) {
      score += CLIENT_NAME_SCORE;
      strong = true;
    }
    if (wholeWord(event.title, p.name)) score += PROJECT_NAME_SCORE;
    if (p.recentRank !== null) score += Math.max(1, RECENT_SCORE - p.recentRank);
    if (strong) strongClients.add(p.clientName);
    return { p, score, strong, index };
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);

  let strong: string | null = null;
  if (strongClients.size === 1) {
    const [top, second] = scored;
    if (top?.strong && (!second || second.score < top.score)) strong = top.p.id;
  }
  return { ids: scored.map((s) => s.p.id), strong };
}
