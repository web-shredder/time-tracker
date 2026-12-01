"use client";

import { useImageState } from "./useImageState";
import styles from "./Mark.module.css";

export type AvatarSize = 20 | 24 | 32;

/** Up to two initials from a name or email: "Casey Moreno" gives "CM", "ops@example.com" gives "O". */
export function initialsOf(name: string, count = 2): string {
  const base = name.includes("@") && !name.includes(" ") ? name.split("@")[0] : name;
  return base
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, count)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");
}

/**
 * A person: their profile photo, or their initials on a neutral fill when there is no photo or
 * it fails to load. Decorative by default, since the name is always written beside it.
 */
export function Avatar({
  name,
  src,
  size = 20,
  className,
}: {
  name: string;
  src?: string | null;
  size?: AvatarSize;
  className?: string;
}) {
  const { state, imgRef, onLoad, onError } = useImageState(src);
  const showImage = Boolean(src) && state !== "failed";
  return (
    <span
      className={`${styles.mark} ${styles.avatar} ${className ?? ""}`}
      data-size={size}
      data-loaded={showImage && state === "loaded" ? "" : undefined}
      aria-hidden="true"
    >
      <span className={styles.initials}>{initialsOf(name, size === 20 ? 1 : 2)}</span>
      {showImage ? (
        // Google photo URLs refuse requests that carry a referrer.
        // eslint-disable-next-line @next/next/no-img-element
        <img ref={imgRef} src={src!} alt="" referrerPolicy="no-referrer" decoding="async" onLoad={onLoad} onError={onError} />
      ) : null}
    </span>
  );
}
