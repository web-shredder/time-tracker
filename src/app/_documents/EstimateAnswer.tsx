"use client";

import { useState, useTransition } from "react";
import { decideEstimate } from "@/server/documents/public-actions";
import styles from "./public-document.module.css";

/** Accept or Decline with the client's typed name. One answer per estimate. */
export function EstimateAnswer({ token }: { token: string }) {
  const [name, setName] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  if (done) {
    return (
      <p className={styles.answered} role="status">
        {done}
      </p>
    );
  }
  function submit(decision: "accepted" | "declined") {
    setError(null);
    start(async () => {
      const r = await decideEstimate(token, decision, name);
      if (r.ok) setDone(r.decision === "accepted" ? `Accepted by ${name.trim()}. Thank you.` : `Declined by ${name.trim()}. Thank you.`);
      else setError(r.error);
    });
  }
  return (
    <form
      className={styles.answer}
      // Enter in the name field does not answer; the person presses one of the two buttons.
      onSubmit={(e) => e.preventDefault()}
    >
      <label className={styles.nameField}>
        <span>Your name</span>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoComplete="name" required />
      </label>
      <div className={styles.answerButtons}>
        <button type="button" className={styles.accept} disabled={pending || !name.trim()} onClick={() => submit("accepted")}>
          Accept estimate
        </button>
        <button type="button" className={styles.decline} disabled={pending || !name.trim()} onClick={() => submit("declined")}>
          Decline
        </button>
      </div>
      {error ? (
        <p className={styles.answerError} role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}
