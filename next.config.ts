import type { NextConfig } from "next";

/** An https URL from the environment, or null. Used to send /privacy and /terms to pages the operator hosts elsewhere. */
function externalUrl(value: string | undefined): string | null {
  const v = value?.trim();
  if (!v) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

const privacyUrl = externalUrl(process.env.BRAND_PRIVACY_URL);
const termsUrl = externalUrl(process.env.BRAND_TERMS_URL);

const nextConfig: NextConfig = {
  // An operator who already publishes a privacy policy or terms can set BRAND_PRIVACY_URL and
  // BRAND_TERMS_URL; the built-in pages then redirect there, and every link in the app follows.
  async redirects() {
    return [
      // The help guides and API docs moved from /help to /docs. Old addresses, their .md versions and
      // requests for Markdown redirect permanently; the guide screenshots stay under /help.
      { source: "/help", destination: "/docs", permanent: true },
      { source: "/help.md", destination: "/docs.md", permanent: true },
      { source: "/help/:path((?!.*\\.(?:webp|png|jpg|jpeg|gif|svg)$).*)", destination: "/docs/:path", permanent: true },
      ...(privacyUrl ? [{ source: "/privacy", destination: privacyUrl, permanent: false }] : []),
      ...(termsUrl ? [{ source: "/terms", destination: termsUrl, permanent: false }] : []),
    ];
  },
  // The invoice and estimate PDF reads its three font files from disk (src/server/documents/pdf.ts);
  // only the functions that draw a PDF carry them.
  outputFileTracingIncludes: {
    "/api/cron/invoices": ["./src/server/documents/fonts/*.ttf"],
    // The demo refresh draws the sample receipt (src/server/demo/billing.ts).
    "/api/cron/demo": ["./src/server/documents/fonts/*.ttf"],
    "/api/w/[slug]/documents/[kind]/[id]/pdf": ["./src/server/documents/fonts/*.ttf"],
    "/invoice/[token]/pdf": ["./src/server/documents/fonts/*.ttf"],
    "/estimate/[token]/pdf": ["./src/server/documents/fonts/*.ttf"],
    "/w/[slug]/invoices/[id]": ["./src/server/documents/fonts/*.ttf"],
    "/w/[slug]/estimates/[id]": ["./src/server/documents/fonts/*.ttf"],
    // The link preview images read the same fonts and the brand mark from public/ (src/app/_public/og.tsx);
    // the ones that are not prerendered draw at request time.
    "/**/opengraph-image": ["./src/server/documents/fonts/*.ttf", "./public/*.svg", "./public/*.png"],
  },
  cacheComponents: true,
  partialPrefetching: true,
  experimental: {
    // Logo uploads are up to 1 MB; leave room for the multipart overhead.
    serverActions: { bodySizeLimit: "1100kb" },
  },
};

export default nextConfig;
