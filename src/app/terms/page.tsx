import type { Metadata } from "next";
import { brand } from "@/brand/config";
import { operator } from "@/brand/legal";
import { PublicFrame } from "../_public/PublicFrame";
import { publicPageMetadata } from "../_public/share";
import { TermsOfUse } from "../_public/TermsOfUse";

export function generateMetadata(): Metadata {
  return publicPageMetadata({
    title: `Terms of use | ${brand.name}`,
    shareTitle: "Terms of use",
    description: `The terms for using ${brand.name}: accounts and workspaces, acceptable use, workspace data and liability.`,
    path: "/terms",
  });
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
