import type { Metadata } from "next";
import { loadLinkScreen } from "@/server/asana/actions";
import { pageAccess } from "../../../_manage/access";
import { LinkProjectsScreen } from "./LinkProjectsScreen";

export const metadata: Metadata = { title: "Link projects" };

// Reads the session, so the page renders per request.
export const instant = false;

/** Settings, Integrations, Link projects: tracker projects without an Asana link, with suggestions. */
export default async function LinkProjectsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  await pageAccess(slug, "admin");
  const data = await loadLinkScreen(slug);
  return <LinkProjectsScreen slug={slug} initial={data.ok ? data : null} error={data.ok ? null : data.error} />;
}
