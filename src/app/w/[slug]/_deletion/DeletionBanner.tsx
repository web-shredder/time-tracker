import Link from "next/link";
import { longDate } from "./format";
import styles from "./deletion.module.css";

/** On every screen of a workspace scheduled for deletion. */
export function DeletionBanner({ slug, dueAt, requestedBy, isOwner }: { slug: string; dueAt: string; requestedBy: string; isOwner: boolean }) {
  return (
    <div className={styles.banner} role="status">
      <p>
        <span className={styles.bannerStrong}>This workspace will be permanently deleted on {longDate(dueAt)}.</span> {requestedBy} scheduled the
        deletion. Until then it is read-only: nothing can be added, changed or deleted.
      </p>
      {isOwner ? (
        <Link href={`/w/${slug}/settings`} className={styles.link}>
          Cancel deletion in Settings
        </Link>
      ) : (
        <span>An owner can cancel it.</span>
      )}
    </div>
  );
}
