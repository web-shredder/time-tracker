"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { IconClose } from "./icons";
import styles from "./Toast.module.css";

export type ToastTone = "neutral" | "error";

export type ToastInput = {
  message: string;
  tone?: ToastTone;
  /** One action, such as Undo. */
  action?: { label: string; onClick: () => void };
  /** Milliseconds before the toast closes. Defaults to 5000; errors default to 8000. */
  duration?: number;
};

type ToastItem = ToastInput & { id: number };

type ToastApi = {
  show: (toast: ToastInput) => number;
  dismiss: (id: number) => void;
};

const ToastContext = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error("useToast must be used inside ToastProvider");
  return api;
}

/**
 * errorMessage replaces the text of every error toast: the public demo, where every error is a
 * refused write, says "The demo is read-only." whatever the screen's own wording.
 */
export function ToastProvider({ children, errorMessage }: { children: ReactNode; errorMessage?: string }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => {
    setToasts((list) => list.filter((t) => t.id !== id));
  }, []);

  const show = useCallback((toast: ToastInput) => {
    const id = nextId.current++;
    const shown = errorMessage && toast.tone === "error" ? { ...toast, message: errorMessage, action: undefined } : toast;
    setToasts((list) => [...list.slice(-2), { ...shown, id }]);
    return id;
  }, [errorMessage]);

  const api = useMemo(() => ({ show, dismiss }), [show, dismiss]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className={styles.region} role="region" aria-label="Notifications">
        {toasts.map((t) => (
          <ToastView key={t.id} toast={t} onDismiss={() => dismiss(t.id)} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

function ToastView({ toast, onDismiss }: { toast: ToastItem; onDismiss: () => void }) {
  const [paused, setPaused] = useState(false);
  const duration = toast.duration ?? (toast.tone === "error" ? 8000 : 5000);

  useEffect(() => {
    if (paused) return;
    const timer = window.setTimeout(onDismiss, duration);
    return () => window.clearTimeout(timer);
  }, [paused, duration, onDismiss]);

  return (
    <div
      className={`${styles.toast} ${toast.tone === "error" ? styles.error : ""} glass`}
      role={toast.tone === "error" ? "alert" : "status"}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <span className={styles.message}>{toast.message}</span>
      {toast.action ? (
        <button
          type="button"
          className={styles.action}
          onClick={() => {
            toast.action?.onClick();
            onDismiss();
          }}
        >
          {toast.action.label}
        </button>
      ) : null}
      <button type="button" className={styles.close} onClick={onDismiss} aria-label="Close">
        <IconClose size={16} />
      </button>
    </div>
  );
}

/** A static toast for the component gallery. Not for app use. */
export function ToastPreview({ message, tone, action }: ToastInput) {
  return (
    <div className={`${styles.toast} ${tone === "error" ? styles.error : ""} glass`}>
      <span className={styles.message}>{message}</span>
      {action ? (
        <button type="button" className={styles.action}>
          {action.label}
        </button>
      ) : null}
      <button type="button" className={styles.close} aria-label="Close">
        <IconClose size={16} />
      </button>
    </div>
  );
}
