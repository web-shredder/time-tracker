import type { ReactNode, SelectHTMLAttributes } from "react";
import { IconChevronDown } from "./icons";
import styles from "./Select.module.css";

export type SelectOption = { value: string; label: string; disabled?: boolean };

export type SelectProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, "children" | "size"> & {
  options: SelectOption[];
  placeholder?: string;
  size?: "md" | "sm";
  /** A 20px mark inside the control before the selected label, such as the person's photo. */
  leading?: ReactNode;
};

export function Select({ options, placeholder, size = "md", leading, className, ...rest }: SelectProps) {
  return (
    <span
      className={`${styles.wrap} ${size === "sm" ? styles.sm : ""} ${className ?? ""}`}
      data-leading={leading ? "" : undefined}
    >
      {leading ? <span className={styles.leading}>{leading}</span> : null}
      <select className={styles.select} {...rest}>
        {placeholder ? (
          <option value="" disabled>
            {placeholder}
          </option>
        ) : null}
        {options.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
      </select>
      <IconChevronDown className={styles.chevron} size={size === "sm" ? 14 : 16} />
    </span>
  );
}
