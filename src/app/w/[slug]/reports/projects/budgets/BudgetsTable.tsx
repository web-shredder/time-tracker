"use client";

// Set budgets: every active fixed-fee and hourly project's total fee or cap, hours budget and
// dates, edited in place, so an imported workspace can fill its budgets in one sitting. A field
// saves when it loses focus or on Enter; Escape puts the saved value back. Under an empty hours
// budget with a fee, the estimate from the fee and a rate is offered; "Use all estimates" accepts
// every offered estimate at once. Accepted estimates are saved as estimated, never as set.

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type KeyboardEvent } from "react";
import { formatHours, parseOptionalMoney } from "@/domain/money";
import { budgetEstimate, estimateRateLabel, type EstimateRate } from "@/domain/projects/budget";
import type { ProjectReportRow } from "@/domain/reports/projects";
import { setProjectBudget } from "@/server/project-budgets";
import { Button } from "@/ui/Button";
import { EmptyState } from "@/ui/EmptyState";
import { Input } from "@/ui/Field";
import { Logo } from "@/ui/Logo";
import { Select } from "@/ui/Select";
import { Tooltip } from "@/ui/Tooltip";
import { useToast } from "@/ui/Toast";
import { HeadCell, SizedTable } from "@/ui/columns/SizedTable";
import { useColumnSizing, type ColumnSpec } from "@/ui/columns/useColumnSizing";
import { IconBack } from "@/ui/icons";
import { useUrlState } from "../../../_lists/parts";
import { budgetValues, type BudgetValues } from "../../../_budget/BudgetFields";
import { feeWord } from "../../../_budget/status";
import { money } from "../../_parts/format";
import styles from "../../reports.module.css";
import terms from "../../retainers/terms/terms.module.css";
import own from "./budgets.module.css";

const COLUMNS: ColumnSpec[] = [
  { key: "name", min: 200, sticky: true },
  { key: "type", width: 88, hide: "tablet" },
  { key: "fee", width: 132 },
  { key: "hours", width: 236 },
  { key: "start", width: 156 },
  { key: "end", width: 156 },
];

type Row = ProjectReportRow;

function estimateOf(values: BudgetValues, rate: EstimateRate | null) {
  if (values.hours.trim() !== "") return null;
  const fee = parseOptionalMoney(values.fee);
  return fee.ok ? budgetEstimate(fee.value, rate) : null;
}

export function BudgetsTable({ slug, rows, rates, logos }: { slug: string; rows: Row[]; rates: Record<string, EstimateRate | null>; logos: Record<string, string | null> }) {
  const router = useRouter();
  const toast = useToast();
  const sizing = useColumnSizing("reports.projects.budgets", COLUMNS);
  const [view, setView] = useUrlState({ show: "" });
  // Saved values per project, shared with the rows so "Use all estimates" can fill them.
  const [saved, setSaved] = useState<Record<string, BudgetValues>>(() =>
    Object.fromEntries(rows.map((r) => [r.projectId, budgetValues({ ...r, budgetCents: r.feeCents })])),
  );
  const [bulk, startBulk] = useTransition();
  const withoutHours = rows.filter((r) => saved[r.projectId].hours === "").length;
  const offered = rows.filter((r) => estimateOf(saved[r.projectId], rates[r.projectId] ?? null) !== null);
  const shown = view.show === "no_hours" ? rows.filter((r) => saved[r.projectId].hours === "") : rows;

  function useAll() {
    startBulk(async () => {
      let done = 0;
      const failed: string[] = [];
      const next = { ...saved };
      for (const r of offered) {
        const values = saved[r.projectId];
        const est = estimateOf(values, rates[r.projectId] ?? null);
        if (!est) continue;
        const v: BudgetValues = { ...values, hours: String(est.minutes / 60), source: "estimated" };
        const res = await setProjectBudget(slug, r.projectId, { ...v, note: "Estimate from the fee accepted" }).catch(() => ({ ok: false as const, error: "" }));
        if (res.ok) {
          next[r.projectId] = v;
          done++;
        } else failed.push(r.projectName);
      }
      setSaved(next);
      toast.show(
        failed.length
          ? { message: `${done} estimates used. Not saved: ${failed.join(", ")}.`, tone: "error" }
          : { message: `${done} ${done === 1 ? "estimate" : "estimates"} used as hours budgets.` },
      );
      router.refresh();
    });
  }

  return (
    <section className={styles.report}>
      <header className={styles.head}>
        <div className={styles.titleBlock}>
          <Link href={`/w/${slug}/reports/projects`} className={own.back}>
            <IconBack size={16} />
            Projects
          </Link>
          <h1 className={styles.title}>Set budgets</h1>
          <p className={styles.meta}>
            {rows.length} active fixed-fee and hourly {rows.length === 1 ? "project" : "projects"}, {withoutHours} without an hours budget
          </p>
        </div>
        <div className={styles.controls}>
          <Select
            size="sm"
            aria-label="Projects shown"
            className={styles.filter}
            value={view.show}
            onChange={(e) => setView({ show: e.target.value })}
            options={[
              { value: "", label: "All projects" },
              { value: "no_hours", label: "Without an hours budget" },
            ]}
          />
          <Button size="sm" variant="primary" onClick={useAll} loading={bulk} disabled={offered.length === 0}>
            Use all estimates{offered.length ? ` (${offered.length})` : ""}
          </Button>
        </div>
      </header>
      <p className={styles.note}>
        A field saves when you leave it. The estimate under an empty hours budget is the fee divided by the project rate, the assigned people&apos;s rates or the
        standard rate in Settings. An estimate you use is marked as estimated until someone types the hours.
      </p>

      {shown.length === 0 ? (
        <EmptyState
          title={rows.length === 0 ? "No active fixed-fee or hourly projects" : "Every project has an hours budget"}
          description={rows.length === 0 ? "Projects of type Fixed fee or Hourly appear here." : "Show all projects to edit their budgets."}
        />
      ) : (
        <SizedTable sizing={sizing} cardClassName={styles.card} className={`${styles.table} ${own.table}`} caption="Project budgets">
          <thead>
            <tr>
              <HeadCell sizing={sizing} col="name" label="Client and project">
                Client and project
              </HeadCell>
              <HeadCell sizing={sizing} col="type" label="Type">
                Type
              </HeadCell>
              <HeadCell sizing={sizing} col="fee" label="Total fee or cap" className={styles.num}>
                Total fee or cap
              </HeadCell>
              <HeadCell sizing={sizing} col="hours" label="Hours budget" className={styles.num}>
                Hours budget
              </HeadCell>
              <HeadCell sizing={sizing} col="start" label="Start date">
                Start date
              </HeadCell>
              <HeadCell sizing={sizing} col="end" label="End date">
                End date
              </HeadCell>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <BudgetRow
                key={r.projectId}
                slug={slug}
                row={r}
                logo={logos[r.clientId] ?? null}
                rate={rates[r.projectId] ?? null}
                saved={saved[r.projectId]}
                onSaved={(v) => setSaved((s) => ({ ...s, [r.projectId]: v }))}
                td={sizing.cell}
                disabled={bulk}
              />
            ))}
          </tbody>
        </SizedTable>
      )}
    </section>
  );
}

function BudgetRow({
  slug,
  row,
  logo,
  rate,
  saved,
  onSaved,
  td,
  disabled,
}: {
  slug: string;
  row: Row;
  logo: string | null;
  rate: EstimateRate | null;
  saved: BudgetValues;
  onSaved: (v: BudgetValues) => void;
  td: ReturnType<typeof useColumnSizing>["cell"];
  disabled: boolean;
}) {
  const toast = useToast();
  const [draft, setDraft] = useState<BudgetValues>(saved);
  const [lastSaved, setLastSaved] = useState<BudgetValues>(saved);
  const [invalid, setInvalid] = useState<keyof BudgetValues | null>(null);
  const [pending, start] = useTransition();
  const name = `${row.clientName}, ${row.projectName}`;
  const word = feeWord(row.type);

  // A bulk "Use all estimates" changed the saved values: take them.
  if (saved !== lastSaved) {
    setLastSaved(saved);
    setDraft(saved);
  }

  function commit(next: BudgetValues = draft) {
    if (next.fee === saved.fee && next.hours === saved.hours && next.source === saved.source && next.startsOn === saved.startsOn && next.endsOn === saved.endsOn) return;
    start(async () => {
      const r = await setProjectBudget(slug, row.projectId, next).catch(() => ({ ok: false as const, error: "Could not reach the server. Try again." }));
      if (!r.ok) {
        setInvalid(r.error.startsWith("Hours budget") ? "hours" : r.error.startsWith(word) ? "fee" : r.error.includes("start") ? "startsOn" : "endsOn");
        toast.show({ message: `${name}: ${r.error}`, tone: "error" });
        return;
      }
      setInvalid(null);
      onSaved(next);
      toast.show({ message: `Saved the budget for ${name}.` });
    });
  }

  const keys = (field: keyof BudgetValues) => (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commit();
    } else if (e.key === "Escape") {
      setDraft((d) => ({ ...d, [field]: saved[field] }));
      setInvalid(null);
    }
  };

  const field = (key: "fee" | "hours" | "startsOn" | "endsOn") => ({
    value: draft[key],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setDraft((d) => ({ ...d, [key]: e.target.value, ...(key === "hours" ? { source: "set" as const } : {}) })),
    onBlur: () => commit(),
    onKeyDown: keys(key),
    "aria-invalid": invalid === key ? true : undefined,
    disabled: pending || disabled,
  });

  const est = estimateOf(draft, rate);
  return (
    <tr>
      <td {...td("name")}>
        <Link href={`/w/${slug}/projects/${row.projectId}`} className={terms.name} title={name}>
          <Logo name={row.clientName} src={logo} colorKey={row.clientId} size={20} />
          <span className={terms.client}>{row.clientName}</span>
          <span className={terms.project}>{row.projectName}</span>
        </Link>
      </td>
      <td {...td("type")}>
        <span className={styles.faint}>{row.type === "hourly" ? "Hourly" : "Fixed fee"}</span>
      </td>
      <td {...td("fee", `${terms.cell} ${own.cell}`)}>
        <Input {...field("fee")} aria-label={`${word}, ${name}`} inputMode="decimal" autoComplete="off" className={terms.numInput} />
      </td>
      <td {...td("hours", `${terms.cell} ${own.cell}`)}>
        <span className={own.hoursCell}>
          {est ? (
            <Tooltip label={`About ${formatHours(est.minutes)} hours at ${money(est.rate.rateCents)} an hour (${estimateRateLabel(est.rate)})`}>
              <button
                type="button"
                className={own.use}
                disabled={pending || disabled}
                onClick={() => {
                  const next = { ...draft, hours: String(est.minutes / 60), source: "estimated" as const };
                  setDraft(next);
                  commit(next);
                }}
              >
                Use {formatHours(est.minutes)} hours
              </button>
            </Tooltip>
          ) : draft.source === "estimated" && draft.hours ? (
            <span className={own.estimated}>Estimated</span>
          ) : null}
          <Input {...field("hours")} aria-label={`Hours budget, ${name}`} inputMode="decimal" autoComplete="off" className={`${terms.numInput} ${own.hoursInput}`} />
        </span>
      </td>
      <td {...td("start", `${terms.cell} ${own.cell}`)}>
        <Input {...field("startsOn")} type="date" aria-label={`Start date, ${name}`} />
      </td>
      <td {...td("end", `${terms.cell} ${own.cell}`)}>
        <Input {...field("endsOn")} type="date" aria-label={`End date, ${name}`} />
      </td>
    </tr>
  );
}
