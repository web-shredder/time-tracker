import type { Metadata } from "next";
import { brand } from "@/brand/config";
import { appOrigin, operator } from "@/brand/legal";
import { PublicFrame } from "../_public/PublicFrame";
import { TermsOfUse } from "../_public/TermsOfUse";

export function generateMetadata(): Metadata {
  const origin = appOrigin();
  return {
    title: { absolute: `Terms of use | ${brand.name}` },
    description: `The terms for using ${brand.name}: accounts and workspaces, acceptable use, workspace data and liability.`,
    alternates: origin ? { canonical: `${origin}/terms` } : undefined,
    robots: { index: true, follow: true },
  };
}

export default function TermsPage() {
  return (
    <PublicFrame wide>
      <main>
        <TermsOfUse op={operator()} product={brand.name} />
      </main>
    </PublicFrame>
  );
}
