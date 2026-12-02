import { addYourTeam } from "./add-your-team";
import { sendAnEstimate } from "./send-an-estimate";
import { sendAnInvoice } from "./send-an-invoice";
import { trackExpenses } from "./track-expenses";
import { moveFromHarvest } from "./move-from-harvest";
import { setUp } from "./set-up";
import type { Guide } from "./types";

/** The guides in reading order: the index lists them in this order, and each links to the next. */
export const GUIDES: Guide[] = [moveFromHarvest, setUp, addYourTeam, sendAnInvoice, sendAnEstimate, trackExpenses];

export type GuideSlug = (typeof GUIDES)[number]["slug"];

export function guideBySlug(slug: string): Guide | null {
  return GUIDES.find((g) => g.slug === slug) ?? null;
}

/** The path of a guide, for links in the app. */
export function helpHref(slug: string): string {
  return `/help/${slug}`;
}
