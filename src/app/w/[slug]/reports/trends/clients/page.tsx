import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { parseRange } from "@/domain/trends/range";
import { requireMember } from "@/lib/session";
import { atLeast } from "@/server/act";
import { loadClientTrends } from "@/server/reports/trends/clients";
import { param } from "../../_parts/format";
import { ReportError } from "../../_parts/states";
import { ClientHealth } from "./ClientHealth";

export const metadata: Metadata = { title: "Client health" };

export const instant = false;

export default async function ClientHealthPage({ params, searchParams }: PageProps<"/w/[slug]/reports/trends/clients">) {
  const { slug } = await params;
  const query = await searchParams;
  const m = await requireMember(slug);
  if (!atLeast(m.role, "manager")) notFound();
  const result = await loadClientTrends(slug, parseRange(param(query.range)), param(query.rollup) === "1");
  if (!result.ok) return <ReportError title="Client health" message={result.error} />;
  return <ClientHealth slug={slug} role={m.role} trends={result.trends} />;
}
