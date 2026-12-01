"use client";

import {
  cloneElement,
  isValidElement,
  useId,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  type TextareaHTMLAttributes,
} from "react";
import styles from "./Field.module.css";

type ControlProps = {
  id?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  className?: string;
};

export type FieldProps = {
  label: string;
  hint?: ReactNode;
  error?: string;
  /** Places the label beside the control instead of above it. */
  inline?: boolean;
  /** One input, textarea, Select or Combobox. Its id and aria attributes are set by Field. */
  children: ReactElement<ControlProps>;
};

export function Field({ label, hint, error, inline = false, children }: FieldProps) {
  const autoId = useId();
  const control = isValidElement(children) ? children : null;
  const id = control?.props.id ?? `field-${autoId}`;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [errorId, hintId].filter(Boolean).join(" ") || undefined;

  return (
    <div className={`${styles.field} ${inline ? styles.inline : ""}`} data-invalid={error ? "" : undefined}>
      <label className={styles.label} htmlFor={id}>
        {label}
      </label>
      <div className={styles.body}>
        {control
          ? cloneElement(control, {
              id,
              "aria-describedby": describedBy,
              "aria-invalid": error ? true : undefined,
            })
          : children}
        {error ? (
          <p id={errorId} className={styles.error}>
            {error}
          </p>
        ) : hint ? (
          <p id={hintId} className={styles.hint}>
            {hint}
          </p>
        ) : null}
      </div>
    </div>
  );
}

export function Input({ className, ...props }: ComponentProps<"input">) {
  return <input className={`${styles.input} ${className ?? ""}`} {...props} />;
}

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={`${styles.input} ${styles.textarea} ${className ?? ""}`} {...props} />;
}

/** Shared control class for other components that render an input-like box. */
export const controlClass = styles.input;
