import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  experimental: {
    // Logo uploads are up to 1 MB; leave room for the multipart overhead.
    serverActions: { bodySizeLimit: "1100kb" },
  },
};

export default nextConfig;
