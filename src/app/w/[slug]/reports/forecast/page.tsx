import type { Metadata } from "next";
import { isId } from "@/server/act";
import { isDate } from "@/server/act";
import { loadForecast } from "@/server/reports/forecast";
import type { ForecastListQuery } from "@/domain/asana/forecast";
import { param } from "../_parts/format";
import { ReportError } from "../_parts/states";
import { ForecastReport } from "./ForecastReport";

export const metadata: Metadata = { title: "Forecast" };

export const instant = false;

/** The list of tasks behind a figure, from ?list= and its keys, or null for the report itself. */
function listQuery(query: Record<string, string | string[] | undefined>): ForecastListQuery | null {
  const list = param(query.list);
  const week = isDate(param(query.week)) ? param(query.week) : undefined;
  switch (list) {
    case "no-assignee":
    case "unknown-assignee":
      return { kind: list, week };
    case "no-due":
    case "no-estimate":
      return { kind: list };
    case "person":
      return isId(param(query.member)) ? { kind: "person", memberId: param(query.member), week } : null;
    case "unassigned":
      return { kind: "unassigned", week };
    case "client":
      return isId(param(query.client)) ? { kind: "client", clientId: param(query.client), week } : null;
    case "retainer":
      return isId(param(query.project)) ? { kind: "retainer", projectId: param(query.project) } : null;
    case "project":
      return isId(param(query.project)) ? { kind: "project", projectId: param(query.project) } : null;
    default:
      return null;
  }
}

export default async function ForecastPage({ params, searchParams }: PageProps<"/w/[slug]/reports/forecast">) {
  const { slug } = await params;
  const query = await searchParams;
  const result = await loadForecast(slug);
  if (!result.ok) return <ReportError title="Forecast" message={result.error} />;
  return <ForecastReport slug={slug} result={result.result} list={listQuery(query)} />;
}
