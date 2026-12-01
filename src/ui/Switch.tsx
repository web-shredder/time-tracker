"use client";

import type { ButtonHTMLAttributes } from "react";
import styles from "./Switch.module.css";

export type SwitchProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "role" | "aria-checked" | "aria-label" | "onChange" | "children"> & {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** The accessible name, such as "Example Client A is active". */
  label: string;
  /** Visible text beside the track, such as "Active". */
  text?: string;
};

/** A two-state switch. Space and Enter toggle it; the text beside it is part of the target. */
export function Switch({ checked, onChange, label, text, className, ...rest }: SwitchProps) {
  return (
    <button
      {...rest}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`${styles.switch} ${className ?? ""}`}
      onClick={() => onChange(!checked)}
    >
      <span className={styles.track} aria-hidden="true">
        <span className={styles.thumb} />
      </span>
      {text ? <span aria-hidden="true">{text}</span> : null}
    </button>
  );
}
