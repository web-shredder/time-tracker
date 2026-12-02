import type { Metadata } from "next";
import { notFound } from "next/navigation";

export const metadata: Metadata = { robots: { index: false, follow: false } };

/**
 * /demo. When a workspace is the public demo, the proxy answers this path itself: it sets the demo
 * cookie and sends the visitor to the demo's Time screen (src/proxy.ts). Reaching this page means no
 * workspace is the public demo, so it is the app's not-found page.
 */
export default function DemoPage() {
  notFound();
}
