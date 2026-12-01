import { requireMember } from "@/lib/session";
import { ReportNav } from "./_parts/ReportNav";
import styles from "./reports.module.css";

// Reads the session, so the reports render per request.
export const instant = false;

/** The report frame: the sub-navigation over the selected report. */
export default async function ReportsLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const m = await requireMember(slug);
  return (
    <div className={styles.frame}>
      <ReportNav slug={slug} role={m.role} />
      {children}
    </div>
  );
}
