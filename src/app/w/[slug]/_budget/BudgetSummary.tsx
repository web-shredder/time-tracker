"use client";

// The budget block in a fixed-fee or hourly project's page header: the status, hours used against
// the hours budget with the same bar as the Projects report, and the dates and fee figures, with
// Edit budget. Owner, admin and the project's managers; the page leaves it out for everyone else.

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { estimateRateLabel } from "@/domain/projects/budget";
import type { ProjectReportRow } from "@/domain/reports/projects";
import { setProjectBudget } from "@/server/project-budgets";
import { Button } from "@/ui/Button";
import { IconEdit } from "@/ui/icons";
import { useToast } from "@/ui/Toast";
import { Tooltip } from "@/ui/Tooltip";
import { UseBar } from "../reports/_parts/charts";
import { entriesHref, hours, hoursShort, money, percent } from "../reports/_parts/format";
import reports from "../reports/reports.module.css";
import { BudgetDialog } from "./BudgetDialog";
import { budgetValues } from "./BudgetFields";
import { feeSourceWord, feeWord, ProjectStatusLabel } from "./status";
import styles from "./budget.module.css";

function longDate(d: string): string {
  return new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
}

export function BudgetSummary({ slug, row, canEdit, seesCost }: { slug: string; row: ProjectReportRow; canEdit: boolean; seesCost: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [key, setKey] = useState(0);
  const [using, setUsing] = useState(false);
  const expected = row.budgetMinutes !== null && row.scheduleShare !== null ? Math.round(row.budgetMinutes * row.scheduleShare) : null;
  const label =
    row.budgetMinutes === null
      ? `${hours(row.usedMinutes)} hours used`
      : `${hours(row.usedMinutes)} of ${hours(row.budgetMinutes)} hours used` +
        (row.scheduleShare !== null ? `, ${percent(row.scheduleShare)} of the schedule elapsed` : "") +
        (row.projection && row.projection.minutes > row.usedMinutes ? `, ${hours(row.projection.minutes)} projected at the end date` : "");

  async function useEstimate() {
    if (!row.estimate) return;
    setUsing(true);
    const r = await setProjectBudget(slug, row.projectId, {
      fee: row.feeCents === null ? "" : String(row.feeCents / 100),
      hours: String(row.estimate.minutes / 60),
      source: "estimated",
      startsOn: row.startsOn ?? "",
      endsOn: row.endsOn ?? "",
      note: "Estimate from the fee accepted",
    }).catch(() => ({ ok: false as const, error: "Could not reach the server. Try again." }));
    setUsing(false);
    if (!r.ok) toast.show({ message: r.error, tone: "error" });
    else {
      toast.show({ message: `Hours budget set to ${hoursShort(row.estimate.minutes)}.` });
      router.refresh();
    }
  }

  return (
    <section className={`${styles.summary} ${reports.vizScope}`} aria-label="Budget">
      <div className={styles.summaryMain}>
        <ProjectStatusLabel status={row.status} />
        <span className={styles.summaryHours}>
          <Link className={reports.figureLink} href={entriesHref(slug, row.filter)}>
            {hoursShort(row.usedMinutes)}
          </Link>
          <span className={styles.summaryOf}>
            {row.budgetMinutes !== null ? ` of ${hoursShort(row.budgetMinutes)} hours` : " hours to date"}
          </span>
          {row.budgetSource === "estimated" ? (
            <Tooltip label="Estimated from the fee. Edit the budget to confirm it.">
              <span className={styles.estimated} tabIndex={0}>
                {" "}
                estimated
              </span>
            </Tooltip>
          ) : null}
        </span>
        {row.budgetMinutes !== null && row.budgetMinutes > 0 ? (
          <UseBar used={row.usedMinutes} allotted={row.budgetMinutes} projected={row.projection?.minutes ?? null} expected={expected} width={180} label={label} />
        ) : row.estimate && canEdit ? (
          <span className={styles.estimate}>
            <span>
              About {hoursShort(row.estimate.minutes)} hours at {money(row.estimate.rate.rateCents)} an hour ({estimateRateLabel(row.estimate.rate)})
            </span>
            <button type="button" className={styles.use} onClick={useEstimate} disabled={using}>
              Use {hoursShort(row.estimate.minutes)} hours
            </button>
          </span>
        ) : null}
      </div>
      <dl className={styles.figures}>
        <div>
          <dt>Dates</dt>
          <dd>
            {row.startsOn ? longDate(row.startsOn) : "No start"} to {row.endsOn ? longDate(row.endsOn) : "no end"}
          </dd>
        </div>
        <div>
          <dt>{feeWord(row.type)}</dt>
          <dd>{row.feeCents !== null ? money(row.feeCents) : <span className={styles.noBudget}>None</span>}</dd>
        </div>
        {row.feePerHourCents !== null ? (
          <div>
            <dt>Fee per hour, {feeSourceWord(row.feeSource).toLowerCase()}</dt>
            <dd>{money(row.feePerHourCents)}</dd>
          </div>
        ) : null}
        {seesCost && row.marginCents !== null ? (
          <div>
            <dt>Margin</dt>
            <dd className={row.marginCents < 0 ? reports.negative : undefined}>{money(row.marginCents)}</dd>
          </div>
        ) : null}
      </dl>
      {canEdit ? (
        <Button
          size="sm"
          className={styles.summaryAction}
          icon={<IconEdit size={16} />}
          onClick={() => {
            setKey((k) => k + 1);
            setEditing(true);
          }}
        >
          Edit budget
        </Button>
      ) : null}
      {editing ? (
        <BudgetDialog
          key={key}
          slug={slug}
          open
          onClose={() => setEditing(false)}
          project={{ id: row.projectId, name: row.projectName, clientName: row.clientName, type: row.type }}
          initial={budgetValues({ ...row, budgetCents: row.feeCents })}
        />
      ) : null}
    </section>
  );
}
