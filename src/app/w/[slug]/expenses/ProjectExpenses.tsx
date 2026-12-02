// A project's expenses for its page: this month, to date and the billable part, and, when the
// project has a dollar budget, the expenses to date against it. The page loads the figures (for
// example with listExpenses and projectExpenseTotals) and passes them in; render it only while
// the Expenses module is on.

import Link from "next/link";
import { buttonClass } from "@/ui/Button";
import { dollars } from "./expenseMath";
import styles from "./expenses.module.css";

export type ProjectExpensesProps = {
  slug: string;
  projectId: string;
  monthCents: number;
  monthCount: number;
  toDateCents: number;
  toDateCount: number;
  billableCents: number;
  /** The project's dollar budget, when it has one. */
  budgetCents?: number | null;
};

export function ProjectExpenses({ slug, projectId, monthCents, monthCount, toDateCents, toDateCount, billableCents, budgetCents }: ProjectExpensesProps) {
  const budget = budgetCents && budgetCents > 0 ? budgetCents : null;
  const share = budget ? toDateCents / budget : 0;
  return (
    <section className={styles.card} aria-labelledby={`expenses-${projectId}`}>
      <div className={styles.cardHead}>
        <h2 className={styles.cardTitle} id={`expenses-${projectId}`}>
          Expenses
        </h2>
        <Link className={buttonClass("secondary", "sm")} href={`/w/${slug}/expenses?project=${projectId}`}>
          View expenses
        </Link>
      </div>
      <div className={styles.stats}>
        <div className={styles.stat}>
          <span className={styles.statValue}>{dollars(monthCents)}</span>
          <span className={styles.statLabel}>This month, {monthCount === 1 ? "1 expense" : `${monthCount} expenses`}</span>
        </div>
        <div className={styles.stat}>
          <span className={styles.statValue}>{dollars(toDateCents)}</span>
          <span className={styles.statLabel}>To date, {toDateCount === 1 ? "1 expense" : `${toDateCount} expenses`}</span>
        </div>
        <div className={styles.stat}>
          <span className={styles.statValue}>{dollars(billableCents)}</span>
          <span className={styles.statLabel}>Billable to date</span>
        </div>
      </div>
      {budget ? (
        <div className={styles.budget}>
          <span className={styles.budgetText}>
            {Math.round(share * 100)}% of the {dollars(budget)} budget in expenses to date
          </span>
          <span className={styles.bar} data-over={share > 1 ? "" : undefined} role="img" aria-label={`${Math.round(share * 100)}% of the budget`}>
            <span className={styles.barFill} style={{ width: `${Math.min(1, share) * 100}%` }} />
          </span>
        </div>
      ) : null}
    </section>
  );
}
