import type { MetadataRoute } from "next";
import { appOrigin } from "@/brand/legal";
import { GUIDES, helpHref } from "./help/_content/guides";

/** The public pages: home, privacy, terms and the help guides. Empty when the app's origin is not configured. */
export default function sitemap(): MetadataRoute.Sitemap {
  const origin = appOrigin();
  if (!origin) return [];
  return ["/", "/privacy", "/terms", "/help", ...GUIDES.map((g) => helpHref(g.slug))].map((path) => ({ url: `${origin}${path}` }));
}
