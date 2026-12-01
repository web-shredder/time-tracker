import { redirect } from "next/navigation";
import { requireMember } from "@/lib/session";

export const instant = false;

/** Reports opens on Retainers for owners, admins and managers, and on Time for members. */
export default async function ReportsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const m = await requireMember(slug);
  redirect(`/w/${slug}/reports/${m.role === "member" ? "time" : "retainers"}`);
}
