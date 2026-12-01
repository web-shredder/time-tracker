import { brand } from "@/brand/config";
import styles from "./entry.module.css";

/** The product name with its mark (src/brand/config.ts), at the top left of sign-in and workspace creation. */
export function Brand() {
  return (
    <div className={styles.brand}>
      <span className={styles.mark} aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={brand.markUrl} alt="" width={20} height={20} />
      </span>
      {brand.name}
    </div>
  );
}

/** The maker credit at the foot of the sign-in page; NEXT_PUBLIC_BRAND_CREDIT=off removes it. */
export function Credit() {
  if (!brand.credit) return null;
  return (
    <p className={styles.credit}>
      <a href={brand.credit.url}>{brand.credit.label}</a>
    </p>
  );
}
