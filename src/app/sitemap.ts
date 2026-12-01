import type { MetadataRoute } from "next";
import { appOrigin } from "@/brand/legal";

/** The three public pages. Empty when the app's origin is not configured. */
export default function sitemap(): MetadataRoute.Sitemap {
  const origin = appOrigin();
  if (!origin) return [];
  return ["/", "/privacy", "/terms"].map((path) => ({ url: `${origin}${path}` }));
}
