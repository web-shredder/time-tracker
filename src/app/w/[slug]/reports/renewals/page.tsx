import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireMember } from "@/lib/session";
import { atLeast } from "@/server/act";
import { loadRenewalsReport } from "@/server/reports/renewals";
import { ReportError } from "../_parts/states";
import { param } from "../_parts/format";
import { RenewalsReport } from "./RenewalsReport";

export const metadata: Metadata = { title: "Renewals" };

export const instant = false;

export default async function RenewalsPage({ params, searchParams }: PageProps<"/w/[slug]/reports/renewals">) {
  const { slug } = await params;
  const query = await searchParams;
  const m = await requireMember(slug);
  if (!atLeast(m.role, "manager")) notFound();
  const result = await loadRenewalsReport(slug);
  if (!result.ok) return <ReportError title="Renewals" message={result.error} />;
  return <RenewalsReport slug={slug} report={result.report} adding={param(query.mode) === "add"} />;
}
