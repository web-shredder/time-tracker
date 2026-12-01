import type { MetadataRoute } from "next";
import { appOrigin } from "@/brand/legal";

/** Search engines may index the public home, privacy, terms and help pages only. */
export default function robots(): MetadataRoute.Robots {
  const origin = appOrigin();
  return {
    rules: { userAgent: "*", allow: ["/$", "/privacy", "/terms", "/help"], disallow: "/" },
    sitemap: origin ? `${origin}/sitemap.xml` : undefined,
  };
}
