import type { CSSProperties } from "react";

/** Number of project colors defined in tokens.css (--project-1 to --project-10). */
export const PROJECT_COLOR_COUNT = 10;

/**
 * CSS custom properties for one project color, to spread into a style prop.
 * The element then reads var(--project-fill), var(--project-text) and var(--project-marker).
 * `color` is 1-based; values outside 1..10 wrap.
 */
export function projectColorStyle(color: number): CSSProperties {
  const n = ((((Math.round(color) - 1) % PROJECT_COLOR_COUNT) + PROJECT_COLOR_COUNT) % PROJECT_COLOR_COUNT) + 1;
  return {
    "--project-fill": `var(--project-${n}-fill)`,
    "--project-marker": `var(--project-${n}-marker)`,
    "--project-text": `var(--project-${n}-text)`,
  } as CSSProperties;
}

/** A stable color index from 1 to 10 for an id or name (FNV-1a hash), for logo letter tiles. */
export function projectColorIndex(id: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return ((hash >>> 0) % PROJECT_COLOR_COUNT) + 1;
}

/**
 * Colors for a set of projects, given oldest first: the palette in order, 1 to 10, then again
 * from 1. The palette lists the light tints first (tokens.css), so the colors a small workspace
 * sees are light, and the saturated and dark ones appear only from the seventh project. An
 * existing project keeps its color when newer projects are added.
 */
export function assignProjectColors(idsOldestFirst: string[]): Map<string, number> {
  const result = new Map<string, number>();
  idsOldestFirst.forEach((id, i) => result.set(id, (i % PROJECT_COLOR_COUNT) + 1));
  return result;
}
