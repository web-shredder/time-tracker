"use client";

import { projectColorIndex, projectColorStyle } from "./projectColors";
import { useImageState } from "./useImageState";
import styles from "./Mark.module.css";

export type LogoSize = 16 | 20 | 24 | 32;

/**
 * A client or workspace: its logo contained on a white tile, or its first letter on the item's
 * color when there is no logo or the image fails to load. Decorative by default, since the name
 * is always written beside it. `colorKey` (an id) picks the color; the name is used without one.
 */
export function Logo({
  name,
  src,
  size = 20,
  colorKey,
  letter: withLetter = true,
  className,
}: {
  name: string;
  src?: string | null;
  size?: LogoSize;
  colorKey?: string;
  /** false draws nothing when there is no image, for places where a letter tile is noise. */
  letter?: boolean;
  className?: string;
}) {
  const { state, imgRef, onLoad, onError } = useImageState(src);
  const showImage = Boolean(src) && state !== "failed";
  const letter = (name.trim()[0] ?? "").toUpperCase();
  if (!showImage && !withLetter) return null;
  return (
    <span
      className={`${styles.mark} ${styles.logo} ${className ?? ""}`}
      data-size={size}
      data-image={showImage ? "" : undefined}
      style={showImage ? undefined : projectColorStyle(projectColorIndex(colorKey ?? name))}
      aria-hidden="true"
    >
      {showImage ? (
        // Logos are stored objects served from the storage bucket, not Next image routes.
        // eslint-disable-next-line @next/next/no-img-element
        <img ref={imgRef} src={src!} alt="" decoding="async" onLoad={onLoad} onError={onError} />
      ) : (
        letter
      )}
    </span>
  );
}
