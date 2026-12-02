"use client";

// Edit budget: a fixed-fee or hourly project's total fee or cap, hours budget, dates and a note for
// the budget history. Opened from the project page header and the Projects report.

import { useEffect, useState } from "react";
import type { EstimateRate } from "@/domain/projects/budget";
import { estimateRateFor, setProjectBudget } from "@/server/project-budgets";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { Field, Textarea } from "@/ui/Field";
import { FormError, useRun } from "../_manage/shared";
import manage from "../_manage/manage.module.css";
import { BudgetFields, type BudgetValues } from "./BudgetFields";

/**
 * The rate an estimate uses, read once the dialog opens: an existing project's, or for a new one
 * the typed project rate, else the chosen people's rates, else the standard rate. undefined while
 * it loads.
 */
export function useEstimateRate(
  slug: string,
  projectId: string | null,
  open: boolean,
  draft: { projectRate?: string; memberIds?: string[] } = {},
): EstimateRate | null | undefined {
  const [rate, setRate] = useState<EstimateRate | null | undefined>(undefined);
  const people = (draft.memberIds ?? []).join(",");
  const typed = draft.projectRate ?? "";
  useEffect(() => {
    if (!open) return;
    let live = true;
    const input = projectId ? { projectId } : { projectRate: typed, memberIds: people ? people.split(",") : [] };
    void estimateRateFor(slug, input).then((r) => {
      if (live) setRate(r.ok ? r.rate : null);
    });
    return () => {
      live = false;
    };
  }, [slug, projectId, open, typed, people]);
  return rate;
}

export function BudgetDialog({
  slug,
  open,
  onClose,
  project,
  initial,
}: {
  slug: string;
  open: boolean;
  onClose: () => void;
  project: { id: string; name: string; clientName: string; type: "fixed_fee" | "hourly" };
  initial: BudgetValues;
}) {
  const { run, pending } = useRun();
  const [values, setValues] = useState<BudgetValues>(initial);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const rate = useEstimateRate(slug, project.id, open);

  function save() {
    setError(null);
    run(() => setProjectBudget(slug, project.id, { ...values, note }), {
      success: `Budget saved for ${project.name}.`,
      onOk: onClose,
      onError: setError,
    });
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Edit budget"
      description={`${project.clientName}, ${project.name}`}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="budget-form" loading={pending}>
            Save budget
          </Button>
        </>
      }
    >
      <form
        id="budget-form"
        className={manage.form}
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <BudgetFields type={project.type} values={values} onChange={setValues} rate={rate} idPrefix="edit-budget" />
        <Field label="Note" hint="Optional. Kept in the budget history, such as the reason for a change of scope.">
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={500} />
        </Field>
        <FormError error={error} />
      </form>
    </Dialog>
  );
}
