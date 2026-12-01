import type { Metadata } from "next";
import { brand } from "@/brand/config";
import { appOrigin, emailConfigured, modelProvider, operator } from "@/brand/legal";
import { PrivacyPolicy } from "../_public/PrivacyPolicy";
import { PublicFrame } from "../_public/PublicFrame";

export function generateMetadata(): Metadata {
  const origin = appOrigin();
  return {
    title: { absolute: `Privacy policy | ${brand.name}` },
    description: `How ${brand.name} collects, uses, stores and shares information, including Google user data.`,
    alternates: origin ? { canonical: `${origin}/privacy` } : undefined,
    robots: { index: true, follow: true },
  };
}

export default function PrivacyPage() {
  return (
    <PublicFrame wide>
      <main>
        <PrivacyPolicy op={operator()} product={brand.name} modelProvider={modelProvider()} email={emailConfigured()} />
      </main>
    </PublicFrame>
  );
}
