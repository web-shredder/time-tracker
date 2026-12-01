import type { Metadata } from "next";
import { parseRange } from "@/domain/trends/range";
import { requireMember } from "@/lib/session";
import { loadTeamTrends } from "@/server/reports/trends/team";
import { param } from "../../_parts/format";
import { ReportError } from "../../_parts/states";
import { TeamHealth } from "./TeamHealth";

export const metadata: Metadata = { title: "Team health" };

export const instant = false;

/** Owner and admin see everyone; a manager or a member sees their own row. */
export default async function TeamHealthPage({ params, searchParams }: PageProps<"/w/[slug]/reports/trends/team">) {
  const { slug } = await params;
  const query = await searchParams;
  const m = await requireMember(slug);
  const bucket = param(query.bucket) === "week" ? "week" : "month";
  const result = await loadTeamTrends(slug, parseRange(param(query.range)), bucket, param(query.team));
  if (!result.ok) return <ReportError title="Team health" message={result.error} />;
  return <TeamHealth slug={slug} role={m.role} trends={result.trends} />;
}
