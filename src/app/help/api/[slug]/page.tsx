import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { brand } from "@/brand/config";
import { appOrigin } from "@/brand/legal";
import { PublicFrame } from "../../../_public/PublicFrame";
import { API_PAGE_SLUGS, apiPage, EXAMPLE_BASE } from "../_content";
import { ApiDocView } from "../ApiDocView";

// One page per API topic and object, prerendered. The host in examples is the app's configured
// address (APP_URL), or an example host when none is set.

export function generateStaticParams() {
  return API_PAGE_SLUGS.map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const page = apiPage(slug);
  const origin = appOrigin();
  if (!page) return {};
  return {
    title: { absolute: `${page.title} | ${brand.name} API` },
    description: page.description,
    alternates: origin ? { canonical: `${origin}/help/api/${slug}` } : undefined,
    robots: { index: true, follow: true },
  };
}

export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const base = appOrigin() ?? EXAMPLE_BASE;
  const page = apiPage(slug, base);
  if (!page) notFound();
  return (
    <PublicFrame wide>
      <main>
        <ApiDocView page={page} base={base} />
      </main>
    </PublicFrame>
  );
}
