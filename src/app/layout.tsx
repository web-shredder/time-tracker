import type { Metadata, Viewport } from "next";
import { Host_Grotesk, Inter } from "next/font/google";
import { brand } from "@/brand/config";
import { appOrigin } from "@/brand/legal";
import { PRODUCT_DESCRIPTION, shareDefaults } from "./_public/share";
import "@/ui/tokens.css";
import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

const hostGrotesk = Host_Grotesk({
  variable: "--font-host-grotesk",
  subsets: ["latin"],
  weight: ["500"],
});

const origin = appOrigin();
const defaults = shareDefaults();
const DESCRIPTION = PRODUCT_DESCRIPTION;

export const metadata: Metadata = {
  // Absolute URLs for canonical links and preview images. Without a configured origin (APP_URL or
  // the Vercel production domain) there is none: pages send no canonical URL, and Next.js writes
  // preview image URLs against its own fallback address (src/app/_public/share.ts).
  ...(origin ? { metadataBase: new URL(origin) } : {}),
  title: brand.name,
  description: DESCRIPTION,
  applicationName: brand.name,
  icons: { icon: brand.iconUrl, apple: brand.appleIconUrl },
  // The preview of any page that sets none of its own. The image is src/app/opengraph-image.tsx.
  openGraph: { ...defaults.openGraph, title: brand.name, description: DESCRIPTION, ...(origin ? { url: `${origin}/` } : {}) },
  twitter: { ...defaults.twitter, title: brand.name, description: DESCRIPTION },
  // Only the public pages are indexed; each of them overrides this.
  robots: { index: false, follow: false },
};

// The paper ground, and the dark ground in dark mode (src/ui/tokens.css), for the browser's own chrome.
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f4f5ee" },
    { media: "(prefers-color-scheme: dark)", color: "#161712" },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${inter.variable} ${hostGrotesk.variable}`}>
      <body>{children}</body>
    </html>
  );
}
