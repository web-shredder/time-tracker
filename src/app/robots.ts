import type { MetadataRoute } from "next";
import { appOrigin } from "@/brand/legal";

/**
 * Search engines and AI crawlers may read the public home, privacy, terms, the /demo page (not the
 * demo itself: /demo/start and the workspace under /w/ stay closed), the docs under /docs (with their
 * Markdown), the old /help addresses that redirect there and the guide screenshots under /help, the
 * link preview images, the web app manifest, /llms.txt, /llms-full.txt and the OpenAPI document only.
 */
export default function robots(): MetadataRoute.Robots {
  const origin = appOrigin();
  return {
    rules: { userAgent: "*", allow: ["/$", "/privacy", "/terms", "/demo$", "/demo/opengraph-image", "/opengraph-image", "/manifest.webmanifest", "/docs", "/help", "/llms.txt", "/llms-full.txt", "/api/v2/openapi.json"], disallow: "/" },
    sitemap: origin ? `${origin}/sitemap.xml` : undefined,
  };
}
