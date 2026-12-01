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
      ...(privacyUrl ? [{ source: "/privacy", destination: privacyUrl, permanent: false }] : []),
      ...(termsUrl ? [{ source: "/terms", destination: termsUrl, permanent: false }] : []),
    ];
  },
  cacheComponents: true,
  partialPrefetching: true,
  experimental: {
    // Logo uploads are up to 1 MB; leave room for the multipart overhead.
    serverActions: { bodySizeLimit: "1100kb" },
  },
};

export default nextConfig;
