import type { Metadata } from "next";
import { pageAccess } from "../../_manage/access";
import { ImportScreen } from "./ImportScreen";

export const metadata: Metadata = { title: "Import from Harvest" };

// Reads the session, so the page renders per request.
export const instant = false;

// A full import reads every Harvest list and can run for minutes. This also sets the limit for
// the server actions this page calls.
export const maxDuration = 300;

export default async function ImportPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  // The import writes cost rates, which only an owner may see or change.
  await pageAccess(slug, "owner");
  return <ImportScreen slug={slug} />;
}
