import { EmptyState } from "@/ui/EmptyState";
import styles from "../reports.module.css";

/** A report that could not load: the page title and the loader's sentence. */
export function ReportError({ title, message }: { title: string; message: string }) {
  return (
    <section className={styles.report}>
      <header className={styles.head}>
        <h1 className={styles.title}>{title}</h1>
      </header>
      <div role="alert">
        <EmptyState title={`The ${title.toLowerCase()} report did not load`} description={message} />
      </div>
    </section>
  );
}

/** The placeholder while a report loads: the head, a summary line and table rows as blocks. */
export function ReportSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <section className={styles.report} aria-busy="true" aria-label="Loading the report">
      <header className={styles.head}>
        <span className={`${styles.skeleton} ${styles.skeletonTitle}`} />
        <span className={`${styles.skeleton} ${styles.skeletonControl}`} />
      </header>
      <span className={`${styles.skeleton} ${styles.skeletonLine}`} />
      <div className={styles.card}>
        {Array.from({ length: rows }, (_, i) => (
          <span key={i} className={`${styles.skeleton} ${styles.skeletonRow}`} />
        ))}
      </div>
    </section>
  );
}
