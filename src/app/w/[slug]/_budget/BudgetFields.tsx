"use client";

// The budget fields of a fixed-fee or hourly project, in New project, Edit project and Edit budget:
// the total fee (or cap), the hours budget with the estimate from the fee, and the dates. The
// estimate is only a suggestion: "Use 80 hours" fills the field and marks it as estimated; typing
// hours marks it as set.

import { formatHours, parseOptionalHours, parseOptionalMoney } from "@/domain/money";
import { budgetEstimate, estimateRateLabel, impliedRateCents, type EstimateRate } from "@/domain/projects/budget";
import { Field, Input } from "@/ui/Field";
import styles from "./budget.module.css";
import manage from "../_manage/manage.module.css";
import { feeWord } from "./status";

export type BudgetValues = { fee: string; hours: string; source: "set" | "estimated"; startsOn: string; endsOn: string };

export const EMPTY_BUDGET: BudgetValues = { fee: "", hours: "", source: "set", startsOn: "", endsOn: "" };

/** Values from a stored project. */
export function budgetValues(p: { budgetCents: number | null; budgetMinutes: number | null; budgetSource?: "set" | "estimated" | null; startsOn: string | null; endsOn: string | null }): BudgetValues {
  return {
    fee: p.budgetCents === null ? "" : (p.budgetCents / 100).toLocaleString("en-US", { minimumFractionDigits: p.budgetCents % 100 ? 2 : 0, maximumFractionDigits: 2 }),
    hours: p.budgetMinutes === null ? "" : formatHours(p.budgetMinutes).replace(/,/g, ""),
    source: p.budgetSource === "estimated" ? "estimated" : "set",
    startsOn: p.startsOn ?? "",
    endsOn: p.endsOn ?? "",
  };
}

function dollars(cents: number): string {
  return `$${(cents / 100).toLocaleString("en-US", { maximumFractionDigits: cents % 100 === 0 ? 0 : 2, minimumFractionDigits: cents % 100 === 0 ? 0 : 2 })}`;
}

/** The line under the hours budget: the estimate with "Use N hours", or the rate the typed hours imply. */
export function EstimateHint({
  type,
  values,
  rate,
  onUse,
}: {
  type: string;
  values: BudgetValues;
  /** undefined while it loads. */
  rate: EstimateRate | null | undefined;
  onUse: (hours: string) => void;
}) {
  const fee = parseOptionalMoney(values.fee);
  const feeCents = fee.ok ? fee.value : null;
  const hours = parseOptionalHours(values.hours);
  const minutes = hours.ok ? hours.value : null;
  if (minutes !== null && minutes > 0) {
    const implied = impliedRateCents(feeCents, minutes);
    if (implied === null) return null;
    return (
      <span className={styles.hint}>
        {dollars(implied)} per hour{values.source === "estimated" ? ", estimated from the fee" : ""}
      </span>
    );
  }
  if (feeCents === null || feeCents <= 0) return <span className={styles.hint}>Enter the {feeWord(type).toLowerCase()} to get an estimate.</span>;
  if (rate === undefined) return null;
  const estimate = budgetEstimate(feeCents, rate);
  if (!estimate) {
    return <span className={styles.hint}>No rate to estimate from. Set a project rate, or a standard hourly rate in Settings.</span>;
  }
  const h = formatHours(estimate.minutes);
  return (
    <span className={styles.estimate}>
      <span>
        About {h} hours at {dollars(estimate.rate.rateCents)} an hour ({estimateRateLabel(estimate.rate)})
      </span>
      <button type="button" className={styles.use} onClick={() => onUse(h.replace(/,/g, ""))}>
        Use {h} hours
      </button>
    </span>
  );
}

export function BudgetFields({
  type,
  values,
  onChange,
  rate,
  idPrefix = "budget",
}: {
  type: "fixed_fee" | "hourly";
  values: BudgetValues;
  onChange: (values: BudgetValues) => void;
  rate: EstimateRate | null | undefined;
  idPrefix?: string;
}) {
  const word = feeWord(type);
  return (
    <>
      <div className={manage.formRow}>
        <Field label={word} hint={type === "hourly" ? "Optional. The most the client pays." : "Optional."}>
          <Input
            id={`${idPrefix}-fee`}
            value={values.fee}
            onChange={(e) => onChange({ ...values, fee: e.target.value })}
            inputMode="decimal"
            placeholder={type === "hourly" ? "$8,000" : "$12,000"}
            autoComplete="off"
          />
        </Field>
        <Field label="Hours budget" hint={<EstimateHint type={type} values={values} rate={rate} onUse={(h) => onChange({ ...values, hours: h, source: "estimated" })} />}>
          <Input
            id={`${idPrefix}-hours`}
            value={values.hours}
            onChange={(e) => onChange({ ...values, hours: e.target.value, source: "set" })}
            inputMode="decimal"
            autoComplete="off"
          />
        </Field>
      </div>
      <div className={manage.formRow}>
        <Field label="Start date" hint="Optional.">
          <Input id={`${idPrefix}-start`} type="date" value={values.startsOn} onChange={(e) => onChange({ ...values, startsOn: e.target.value })} />
        </Field>
        <Field label="End date" hint="Optional.">
          <Input id={`${idPrefix}-end`} type="date" value={values.endsOn} onChange={(e) => onChange({ ...values, endsOn: e.target.value })} />
        </Field>
      </div>
    </>
  );
}
