import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { brand } from "@/brand/config";
import { appOrigin } from "@/brand/legal";
import { apiHref, mdHref } from "../../../help/docs-paths";
import { API_PAGE_SLUGS, apiPage, EXAMPLE_BASE } from "../../../help/api/_content";
import { endpointId, groupOf, routesOn } from "../../../help/api/_nav";
import { ApiDocView } from "../../../help/api/ApiDocView";
import { DocsShell } from "../../../help/api/DocsShell";

// One page per API topic and object, prerendered. The host in examples is the app's configured
// address (APP_URL), or an example host when none is set.

export function generateStaticParams() {
  return API_PAGE_SLUGS.map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const page = apiPage(slug);
  if (!page) return {};
  const origin = appOrigin();
  const path = apiHref(slug);
  return {
    title: { absolute: `${page.title} | ${brand.name} API` },
    description: page.description,
    alternates: origin ? { canonical: `${origin}${path}`, types: { "text/markdown": `${origin}${mdHref(path)}` } } : { types: { "text/markdown": mdHref(path) } },
    robots: { index: true, follow: true },
  };
}

export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const base = appOrigin() ?? EXAMPLE_BASE;
  const page = apiPage(slug, base);
  if (!page) notFound();
  const href = apiHref(slug);
  const endpoints = routesOn(slug).map((r) => ({ id: endpointId(r), method: r.method, title: r.summary }));
  return (
    <DocsShell current={href} base={base} endpoints={endpoints} mdPath={mdHref(href)}>
      <ApiDocView page={page} base={base} group={groupOf(href, base) ?? undefined} />
    </DocsShell>
  );
}
