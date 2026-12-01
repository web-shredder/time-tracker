import { redirect } from "next/navigation";
import { requireMember } from "@/lib/session";

export const instant = false;

/** Trends opens on Agency health for owners, admins and managers, and on Team health for members. */
export default async function TrendsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const m = await requireMember(slug);
  redirect(`/w/${slug}/reports/trends/${m.role === "member" ? "team" : "agency"}`);
}
