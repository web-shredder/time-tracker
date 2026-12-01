// Suggested links between tracker projects and Asana projects, by name. A suggestion is an Asana
// project whose name contains the tracker project's client name or the project's own name
// (compared without case, accents or punctuation). Generic project names such as "Retainer" match
// only together with the client name, so every client's "Retainer" does not match one board.

import { normalize } from "../search";

export type TrackerProjectForLink = { id: string; name: string; clientName: string };
export type AsanaProjectForLink = { gid: string; name: string };

export type LinkSuggestion = {
  projectId: string;
  asanaProjectGid: string;
  asanaProjectName: string;
  /** Why it was suggested, for the row's secondary text. */
  reason: "client_and_project" | "client" | "project";
  score: number;
};

/** Words that say what kind of project something is, not whose. */
const GENERIC = new Set([
  "retainer", "project", "projects", "hourly", "fixed", "fee", "internal", "monthly", "ongoing", "general",
  "seo", "content", "website", "web", "design", "support", "maintenance", "marketing", "board", "tasks", "the", "and",
]);

function contains(hay: string, needle: string): boolean {
  if (!needle) return false;
  return ` ${hay} `.includes(` ${needle} `);
}

/** True when a normalized name says only what kind of project it is. */
export function isGenericName(name: string): boolean {
  const words = normalize(name).split(" ").filter(Boolean);
  return words.length === 0 || words.every((w) => GENERIC.has(w) || /^\d+$/.test(w));
}

/** The score of one pair, 0 for no match. */
export function linkScore(project: TrackerProjectForLink, asana: AsanaProjectForLink): { score: number; reason: LinkSuggestion["reason"] } | null {
  const a = normalize(asana.name);
  const client = normalize(project.clientName);
  const name = normalize(project.name);
  const hasClient = client.length >= 2 && contains(a, client);
  const specific = !isGenericName(project.name) && name.length >= 3;
  const hasName = name.length >= 2 && contains(a, name);
  if (hasClient && hasName) return { score: 100 + name.length + client.length, reason: "client_and_project" };
  if (hasClient) return { score: 50 + client.length, reason: "client" };
  if (hasName && specific) return { score: 40 + name.length, reason: "project" };
  return null;
}

/**
 * The best Asana project for each unlinked tracker project. Each Asana project is suggested to one
 * tracker project at most (the best scoring pair wins, then the other projects take their next
 * best), so confirming every row never links one board twice by accident.
 */
export function suggestLinks(projects: TrackerProjectForLink[], asanaProjects: AsanaProjectForLink[]): LinkSuggestion[] {
  const pairs: LinkSuggestion[] = [];
  for (const p of projects) {
    for (const a of asanaProjects) {
      const s = linkScore(p, a);
      if (s) pairs.push({ projectId: p.id, asanaProjectGid: a.gid, asanaProjectName: a.name, reason: s.reason, score: s.score });
    }
  }
  pairs.sort((x, y) => y.score - x.score || x.asanaProjectName.localeCompare(y.asanaProjectName));
  const usedProject = new Set<string>();
  const usedAsana = new Set<string>();
  const out: LinkSuggestion[] = [];
  for (const pair of pairs) {
    if (usedProject.has(pair.projectId) || usedAsana.has(pair.asanaProjectGid)) continue;
    usedProject.add(pair.projectId);
    usedAsana.add(pair.asanaProjectGid);
    out.push(pair);
  }
  return out;
}
