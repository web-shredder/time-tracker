import type { MetadataRoute } from "next";
import { appOrigin } from "@/brand/legal";
import { DOCS, guideHref } from "./help/docs-paths";
import { navOrder } from "./help/api/_nav";
import { GUIDES_INDEX } from "./help/api/_overview";
import { publicDemoOn } from "./_public/DemoLink";

/**
 * The public pages: home, privacy, terms, /demo while a workspace is the public demo, and each docs
 * page. Empty when the app's origin is not configured.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const origin = appOrigin();
  if (!origin) return [];
  const docs = [DOCS, guideHref(GUIDES_INDEX.slug), ...navOrder(origin).map((p) => p.href)];
  const demo = (await publicDemoOn()) ? ["/demo"] : [];
  return ["/", "/privacy", "/terms", ...demo, ...new Set(docs)].map((path) => ({ url: `${origin}${path}` }));
}
