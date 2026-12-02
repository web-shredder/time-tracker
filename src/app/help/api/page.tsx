import type { Metadata } from "next";
import Link from "next/link";
import { brand } from "@/brand/config";
import { appOrigin } from "@/brand/legal";
import publicStyles from "../../_public/public.module.css";
import { PublicFrame } from "../../_public/PublicFrame";
import helpStyles from "../help.module.css";
import { API_OVERVIEW, apiPages, EXAMPLE_BASE } from "./_content";

export function generateMetadata(): Metadata {
  const origin = appOrigin();
  return {
    title: { absolute: `${API_OVERVIEW.title} | ${brand.name} help` },
    description: API_OVERVIEW.description,
    alternates: origin ? { canonical: `${origin}/help/api` } : undefined,
    robots: { index: true, follow: true },
  };
}

export default function ApiOverviewPage() {
  const base = appOrigin() ?? EXAMPLE_BASE;
  return (
    <PublicFrame wide>
      <main className={`${publicStyles.doc} ${helpStyles.guide}`}>
        <p className={helpStyles.crumb}>
          <Link href="/help">Help</Link>
        </p>
        <h1>API</h1>
        {API_OVERVIEW.lead.map((t) => (
          <p key={t}>{t.replaceAll("{base}", base)}</p>
        ))}
        <ul className={helpStyles.index}>
          {apiPages(base).map((p) => (
            <li key={p.slug}>
              <Link href={`/help/api/${p.slug}`} className={helpStyles.indexTitle}>
                {p.title}
              </Link>
              <p className={helpStyles.indexText}>{p.description}</p>
            </li>
          ))}
        </ul>
      </main>
    </PublicFrame>
  );
}
