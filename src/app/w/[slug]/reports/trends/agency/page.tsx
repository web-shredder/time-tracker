import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { parseRange } from "@/domain/trends/range";
import { requireMember } from "@/lib/session";
import { atLeast } from "@/server/act";
import { loadAgencyTrends } from "@/server/reports/trends/agency";
import { param } from "../../_parts/format";
import { ReportError } from "../../_parts/states";
import { AgencyHealth } from "./AgencyHealth";

export const metadata: Metadata = { title: "Agency health" };

export const instant = false;

export default async function AgencyHealthPage({ params, searchParams }: PageProps<"/w/[slug]/reports/trends/agency">) {
  const { slug } = await params;
  const query = await searchParams;
  const m = await requireMember(slug);
  if (!atLeast(m.role, "manager")) notFound();
  const view = param(query.view) === "compare" ? "compare" : "health";
  const result = await loadAgencyTrends(slug, parseRange(param(query.range)), {
    projectGroup: view === "health" ? param(query.pgroup) : "",
    compare: view === "compare",
  });
  if (!result.ok) return <ReportError title="Agency health" message={result.error} />;
  return <AgencyHealth slug={slug} role={m.role} trends={result.trends} view={view} />;
}
