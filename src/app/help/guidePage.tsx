import type { Metadata } from "next";
import { brand } from "@/brand/config";
import { appOrigin } from "@/brand/legal";
import { PublicFrame } from "../_public/PublicFrame";
import { guideBySlug, helpHref } from "./_content/guides";
import { GuideView } from "./GuideView";

// Each guide has its own static route (help/<slug>/page.tsx), so the pages are prerendered and an
// unknown guide address is a plain 404.

function guideOf(slug: string) {
  const guide = guideBySlug(slug);
  if (!guide) throw new Error(`No help guide "${slug}".`);
  return guide;
}

export function guideMetadata(slug: string): Metadata {
  const guide = guideOf(slug);
  const origin = appOrigin();
  return {
    title: { absolute: `${guide.title} | ${brand.name} help` },
    description: guide.description,
    alternates: origin ? { canonical: `${origin}${helpHref(guide.slug)}` } : undefined,
    robots: { index: true, follow: true },
  };
}

export function GuidePage({ slug }: { slug: string }) {
  return (
    <PublicFrame wide>
      <main>
        <GuideView guide={guideOf(slug)} />
      </main>
    </PublicFrame>
  );
}
