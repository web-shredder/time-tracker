import type { Metadata } from "next";
import { brand } from "@/brand/config";
import { emailConfigured, modelProvider, operator } from "@/brand/legal";
import { PrivacyPolicy } from "../_public/PrivacyPolicy";
import { PublicFrame } from "../_public/PublicFrame";
import { publicPageMetadata } from "../_public/share";

export function generateMetadata(): Metadata {
  return publicPageMetadata({
    title: `Privacy policy | ${brand.name}`,
    shareTitle: "Privacy policy",
    description: `How ${brand.name} collects, uses, stores and shares information, including Google user data.`,
    path: "/privacy",
  });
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
