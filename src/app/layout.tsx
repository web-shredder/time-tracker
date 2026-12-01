import type { Metadata } from "next";
import { Host_Grotesk, Inter } from "next/font/google";
import { brand } from "@/brand/config";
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

export const metadata: Metadata = {
  title: brand.name,
  icons: { icon: brand.iconUrl, apple: brand.appleIconUrl },
  // Only the public home, privacy and terms pages are indexed; each of them overrides this.
  robots: { index: false, follow: false },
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
