import type { Metadata } from "next";
import { loadAsanaStatus } from "@/server/asana/actions";
import { pageAccess } from "../../_manage/access";
import { AsanaScreen } from "./AsanaScreen";

export const metadata: Metadata = { title: "Asana" };

// Reads the session, so the page renders per request.
export const instant = false;

/** Settings, Integrations: the workspace's Asana connection. Owner and admin. */
export default async function IntegrationsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  await pageAccess(slug, "admin");
  const status = await loadAsanaStatus(slug);
  if (!status.ok) throw new Error(status.error);
  return <AsanaScreen slug={slug} initial={status.status} />;
}
