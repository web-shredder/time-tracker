import type { Metadata } from "next";
import { brand } from "@/brand/config";
import { appOrigin } from "@/brand/legal";

// Link previews (Open Graph and X cards) for the public pages. The image comes from the nearest
// opengraph-image file above the page (src/app/opengraph-image.tsx, demo/, docs/, docs/api/), which
// Next.js adds to og:image and, because no page sets twitter.images, to twitter:image as well.
//
// Absolute URLs need the app's origin (APP_URL, or the Vercel production domain; see appOrigin()).
// Without one the root layout sets no metadataBase, pages send no canonical or og:url, and Next.js
// writes image URLs against its own fallback (the local server, or the deployment's own Vercel
// address), so previews work only where that address is reachable.

/** What the product is, in one sentence: the home page's description and the default preview's. */
export const PRODUCT_DESCRIPTION = `${brand.name} records the hours a team spends on client projects and compares them with each client's retainer, fee and contract.`;

/** og:site_name, og:type, og:locale and the card type, shared by every page. */
export function shareDefaults(): Pick<Metadata, "openGraph" | "twitter"> {
  return {
    openGraph: { siteName: brand.name, type: "website", locale: "en_US" },
    twitter: { card: "summary_large_image" },
  };
}

/** The Open Graph and X card fields of one public page, and its canonical URL when the origin is known. */
export function shareMetadata(page: { title: string; description: string; path: string }): Pick<Metadata, "openGraph" | "twitter"> & {
  canonical: string | undefined;
} {
  const origin = appOrigin();
  const url = origin ? `${origin}${page.path}` : undefined;
  const defaults = shareDefaults();
  return {
    canonical: url,
    openGraph: { ...defaults.openGraph, title: page.title, description: page.description, ...(url ? { url } : {}) },
    twitter: { ...defaults.twitter, title: page.title, description: page.description },
  };
}

/** Metadata for a public page: its title and description, canonical URL, preview fields and indexing. */
export function publicPageMetadata(page: {
  /** The browser tab title. */
  title: string;
  /** The preview title, when it differs from the tab title. */
  shareTitle?: string;
  description: string;
  path: string;
  /** Other representations, such as the page's Markdown. */
  types?: Record<string, string>;
  index?: boolean;
}): Metadata {
  const { canonical, openGraph, twitter } = shareMetadata({ title: page.shareTitle ?? page.title, description: page.description, path: page.path });
  const alternates = canonical || page.types ? { ...(canonical ? { canonical } : {}), ...(page.types ? { types: page.types } : {}) } : undefined;
  return {
    title: { absolute: page.title },
    description: page.description,
    alternates,
    openGraph,
    twitter,
    robots: page.index === false ? { index: false, follow: false } : { index: true, follow: true },
  };
}
