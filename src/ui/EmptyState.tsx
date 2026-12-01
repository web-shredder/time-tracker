import type { ReactNode } from "react";
import styles from "./EmptyState.module.css";

export type EmptyStateProps = {
  title: string;
  /** One sentence that says what to do next. */
  description: string;
  /** One action, usually a Button. */
  action?: ReactNode;
  /** One quiet line under the action, such as a link to a help guide. */
  footnote?: ReactNode;
};

export function EmptyState({ title, description, action, footnote }: EmptyStateProps) {
  return (
    <div className={styles.root}>
      <h3 className={styles.title}>{title}</h3>
      <p className={styles.description}>{description}</p>
      {action ? <div className={styles.action}>{action}</div> : null}
      {footnote ?? null}
    </div>
  );
}
