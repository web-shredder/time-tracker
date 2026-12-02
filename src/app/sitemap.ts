import type { MetadataRoute } from "next";
import { appOrigin } from "@/brand/legal";
import { DOCS, guideHref } from "./help/docs-paths";
import { navOrder } from "./help/api/_nav";
import { GUIDES_INDEX } from "./help/api/_overview";

/** The public pages: home, privacy, terms and each docs page. Empty when the app's origin is not configured. */
export default function sitemap(): MetadataRoute.Sitemap {
  const origin = appOrigin();
  if (!origin) return [];
  const docs = [DOCS, guideHref(GUIDES_INDEX.slug), ...navOrder(origin).map((p) => p.href)];
  return ["/", "/privacy", "/terms", ...new Set(docs)].map((path) => ({ url: `${origin}${path}` }));
}
