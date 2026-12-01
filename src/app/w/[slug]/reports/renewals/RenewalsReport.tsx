"use client";

import Link from "next/link";
import { useState } from "react";
import { addDaysTo, contractEnd, daysUntil, RENEWAL_SHORT, type Renewal } from "@/domain/contracts";
import { GROUP_TITLES, type RenewalRow, type RenewalsReport as Report } from "@/domain/reports/renewals";
import { saveContract } from "@/server/contracts";
import { Avatar } from "@/ui/Avatar";
import { Button } from "@/ui/Button";
import { EmptyState } from "@/ui/EmptyState";
import { IconButton } from "@/ui/IconButton";
import { IconAddContract, IconBack, IconCheck, IconNext } from "@/ui/icons";
import { Logo } from "@/ui/Logo";
import { HeadCell, SizedTable } from "@/ui/columns/SizedTable";
import { Truncate } from "@/ui/columns/Truncate";
import { useColumnSizing, type ColumnSpec } from "@/ui/columns/useColumnSizing";
import { ContractStatus } from "../../_contracts/ContractStatus";
import { formatDate, useRun } from "../../_manage/shared";
import { ReportQuery, useQueryNav } from "../_parts/controls";
import { money } from "../_parts/format";
import styles from "../reports.module.css";
import own from "./renewals.module.css";

type Props = { slug: string; report: Report; adding: boolean };

export function RenewalsReport(props: Props) {
  return (
    <ReportQuery>
      <Renewals {...props} />
    </ReportQuery>
  );
}

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

function Renewals({ slug, report, adding }: Props) {
  const { go } = useQueryNav();
  const missing = report.retainersWithoutContract;

  if (adding) return <AddContracts slug={slug} report={report} onDone={() => go({ mode: null })} />;

  return (
    <section className={styles.report}>
      <header className={styles.head}>
        <div className={styles.titleBlock}>
          <h1 className={styles.title}>Renewals</h1>
          <p className={styles.meta}>Contracts by the next date someone decides on renewal</p>
        </div>
        {missing.length ? (
          <div className={styles.controls}>
            <Button variant="highlight" icon={<IconAddContract size={16} />} onClick={() => go({ mode: "add" })}>
              Add contracts
            </Button>
          </div>
        ) : null}
      </header>

      {missing.length ? (
        <p className={styles.summary}>
          {plural(missing.length, "retainer has", "retainers have")} no contract recorded.{" "}
          <button type="button" className={styles.summaryLink} onClick={() => go({ mode: "add" })}>
            List {missing.length === 1 ? "it" : "them"}
          </button>
        </p>
      ) : null}

      {report.rows.length === 0 ? (
        <EmptyState
          title="No contracts recorded"
          description="Add a contract on a project's Contract tab, or add several at once for the retainers that have none."
        />
      ) : (
        <div className={own.groups}>
          {report.groups.map((g) => (
            <section key={g.key} className={`${styles.section} ${g.key === "overdue" ? own.overdue : ""}`} aria-labelledby={`group-${g.key}`}>
              <h2 id={`group-${g.key}`} className={own.groupTitle}>
                {GROUP_TITLES[g.key]}
                <span className={own.groupCount}>{g.rows.length}</span>
              </h2>
              <RenewalTable slug={slug} rows={g.rows} today={report.today} caption={GROUP_TITLES[g.key]} />
            </section>
          ))}
        </div>
      )}
    </section>
  );
}

function Relative({ date, today }: { date: string | null; today: string }) {
  if (!date) return null;
  const d = daysUntil(today, date);
  const text = d === 0 ? "today" : d === 1 ? "tomorrow" : d > 1 ? `in ${d} days` : d === -1 ? "yesterday" : `${-d} days ago`;
  return <span className={own.relative}>{text}</span>;
}

/** One width set for every group's table, so the groups line up. */
const RENEWAL_COLUMNS: ColumnSpec[] = [
  { key: "client", min: 180, sticky: true },
  { key: "project", min: 160, hide: "phone" },
  { key: "fee", width: 104, hide: "tablet" },
  { key: "ends", width: 116, hide: "narrow" },
  { key: "deadline", width: 236, phoneWidth: 136, min: 120 },
  { key: "renewal", width: 112, hide: "tablet" },
  { key: "person", width: 168, hide: "desktop" },
  { key: "open", width: 44, resizable: false },
];

function RenewalTable({ slug, rows, today, caption }: { slug: string; rows: RenewalRow[]; today: string; caption: string }) {
  const sizing = useColumnSizing("reports.renewals", RENEWAL_COLUMNS);
  const td = sizing.cell;
  return (
    <SizedTable sizing={sizing} cardClassName={styles.card} className={styles.table} caption={caption}>
      <thead>
        <tr>
          <HeadCell sizing={sizing} col="client" label="Client">
            Client
          </HeadCell>
          <HeadCell sizing={sizing} col="project" label="Project">
            Project
          </HeadCell>
          <HeadCell sizing={sizing} col="fee" label="Monthly fee" className={styles.num}>
            Monthly fee
          </HeadCell>
          <HeadCell sizing={sizing} col="ends" label="Ends">
            Ends
          </HeadCell>
          <HeadCell sizing={sizing} col="deadline" label="Notice deadline">
            Notice deadline
          </HeadCell>
          <HeadCell sizing={sizing} col="renewal" label="Renewal">
            Renewal
          </HeadCell>
          <HeadCell sizing={sizing} col="person" label="Responsible">
            Responsible
          </HeadCell>
          <HeadCell sizing={sizing} col="open" label="Open">
            <span className="visually-hidden">Open</span>
          </HeadCell>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const href = `/w/${slug}/projects/${r.projectId}?tab=contract`;
          return (
            <tr key={r.contractId}>
              <td {...td("client")}>
                <span className={styles.nameCell}>
                  <Logo name={r.clientName} src={r.clientLogoUrl} colorKey={r.clientId} size={20} />
                  <span className={styles.nameStack}>
                    <Truncate text={r.clientName} />
                    <span className={styles.phoneOnly}>{r.projectName}</span>
                  </span>
                </span>
              </td>
              <td {...td("project")}>
                <Truncate text={r.projectName} />
              </td>
              <td {...td("fee", styles.num)}>{r.monthlyFeeCents !== null ? money(r.monthlyFeeCents) : null}</td>
              <td {...td("ends", own.date)}>
                {r.endsOn ? formatDate(r.endsOn) : <span className={styles.faint}>No end date</span>}
              </td>
              <td {...td("deadline", own.date)}>
                <span className={own.deadline}>
                  <ContractStatus status={r.status} iconOnly />
                  {r.noticeDeadline ? (
                    <>
                      {formatDate(r.noticeDeadline)}
                      {r.status === "auto_renews" && r.endsOn ? (
                        <span className={own.relative}>renews {formatDate(addDaysTo(r.endsOn, 1)).replace(/, \d{4}$/, "")}</span>
                      ) : (
                        <Relative date={r.noticeDeadline} today={today} />
                      )}
                    </>
                  ) : (
                    <span className={styles.faint}>None</span>
                  )}
                </span>
              </td>
              <td {...td("renewal")}>{RENEWAL_SHORT[r.renewal]}</td>
              <td {...td("person")}>
                {r.owner ? (
                  <span className={own.person}>
                    <Avatar name={r.owner.name} src={r.owner.avatarUrl} size={20} />
                    <Truncate text={r.owner.name} />
                  </span>
                ) : null}
              </td>
              <td {...td("open", styles.actionCell)}>
                <Link href={href} className={styles.expand} aria-label={`Open the contract for ${r.clientName}, ${r.projectName}`} title="Open contract">
                  <IconNext size={16} />
                </Link>
              </td>
            </tr>
          );
        })}
      </tbody>
    </SizedTable>
  );
}

/* Add contracts: one editable row per retainer without a contract. */

type Draft = { startsOn: string; endsOn: string; renewal: Renewal; term: string; noticeDays: string };

const EMPTY: Draft = { startsOn: "", endsOn: "", renewal: "manual", term: "12", noticeDays: "30" };

function AddContracts({ slug, report, onDone }: { slug: string; report: Report; onDone: () => void }) {
  // Rows stay listed after saving, marked saved, so the list does not jump while someone types.
  const [rows] = useState(report.retainersWithoutContract);
  const [saved, setSaved] = useState<Set<string>>(new Set());
  const left = rows.filter((r) => !saved.has(r.id)).length;

  return (
    <section className={styles.report}>
      <header className={styles.head}>
        <div className={styles.titleBlock}>
          <h1 className={styles.title}>Add contracts</h1>
          <p className={styles.meta}>
            {left === 0 ? "Every listed retainer has a contract" : `${plural(left, "retainer", "retainers")} without a contract`}. Save each row on its own.
          </p>
        </div>
        <div className={styles.controls}>
          <Button icon={<IconBack size={16} />} onClick={onDone}>
            Renewals
          </Button>
        </div>
      </header>
      {rows.length === 0 ? (
        <EmptyState title="Every retainer has a contract" description="New retainers appear here until a contract is recorded." />
      ) : (
        <BulkTable slug={slug} rows={rows} saved={saved} onSaved={(id) => setSaved((s) => new Set(s).add(id))} />
      )}
    </section>
  );
}

const BULK_COLUMNS: ColumnSpec[] = [
  { key: "retainer", min: 200, sticky: true },
  { key: "start", width: 150, min: 128 },
  { key: "end", width: 150, min: 128 },
  { key: "renewal", width: 150, min: 120 },
  { key: "months", width: 88, min: 64 },
  { key: "notice", width: 88, min: 64 },
  { key: "save", width: 56, resizable: false },
];

function BulkTable({
  slug,
  rows,
  saved,
  onSaved,
}: {
  slug: string;
  rows: Report["retainersWithoutContract"];
  saved: Set<string>;
  onSaved: (id: string) => void;
}) {
  const sizing = useColumnSizing("reports.renewals.add", BULK_COLUMNS);
  const head = (col: string, label: string, num = false) => (
    <HeadCell sizing={sizing} col={col} label={label} className={num ? styles.num : undefined}>
      {label}
    </HeadCell>
  );
  return (
    <SizedTable sizing={sizing} cardClassName={styles.card} className={`${styles.table} ${own.bulkTable}`} caption="Retainers without a contract">
      <thead>
        <tr>
          {head("retainer", "Retainer")}
          {head("start", "Start date")}
          {head("end", "End date")}
          {head("renewal", "Renewal")}
          {head("months", "Months", true)}
          {head("notice", "Notice days", true)}
          <HeadCell sizing={sizing} col="save" label="Save">
            <span className="visually-hidden">Save</span>
          </HeadCell>
        </tr>
      </thead>
      <tbody>
        {rows.map((p) => (
          <BulkRow key={p.id} slug={slug} project={p} saved={saved.has(p.id)} onSaved={() => onSaved(p.id)} sizing={sizing} />
        ))}
      </tbody>
    </SizedTable>
  );
}

function BulkRow({
  slug,
  project,
  saved,
  onSaved,
  sizing,
}: {
  slug: string;
  project: Report["retainersWithoutContract"][number];
  saved: boolean;
  onSaved: () => void;
  sizing: ReturnType<typeof useColumnSizing>;
}) {
  const td = sizing.cell;
  const { run, pending } = useRun();
  const [d, setD] = useState<Draft>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const name = `${project.clientName}, ${project.name}`;
  const set = (patch: Partial<Draft>) =>
    setD((prev) => {
      const next = { ...prev, ...patch };
      // Fill the end date from the start and the term while the end is empty.
      if (patch.startsOn && !prev.endsOn && /^\d{4}-\d{2}-\d{2}$/.test(patch.startsOn) && Number(next.term) > 0) {
        next.endsOn = contractEnd(patch.startsOn, Number(next.term));
      }
      return next;
    });

  function save() {
    setError(null);
    run(
      () =>
        saveContract(slug, project.id, {
          startsOn: d.startsOn,
          endsOn: d.endsOn,
          renewal: d.renewal,
          renewalTermMonths: d.term,
          noticeDays: d.noticeDays,
          ownerMemberId: null,
          notes: "",
          documentUrl: "",
        }),
      { success: `Contract added for ${name}.`, onOk: onSaved, onError: setError },
    );
  }

  return (
    <tr className={saved ? own.savedRow : undefined}>
      <td {...td("retainer")}>
        <span className={styles.nameCell}>
          <Logo name={project.clientName} src={project.clientLogoUrl} colorKey={project.clientId} size={20} />
          <span className={styles.nameStack}>
            <Truncate text={project.clientName} />
            <span className={own.relative} style={{ marginLeft: 0 }}>
              {project.name}
            </span>
            {error ? (
              <span className={own.rowError} role="alert">
                {error}
              </span>
            ) : null}
          </span>
        </span>
      </td>
      <td {...td("start")}>
        <input
          type="date"
          className={own.bulkInput}
          aria-label={`Start date for ${name}`}
          value={d.startsOn}
          disabled={saved}
          aria-invalid={error && !d.startsOn ? true : undefined}
          onChange={(e) => set({ startsOn: e.target.value })}
        />
      </td>
      <td {...td("end")}>
        <input type="date" className={own.bulkInput} aria-label={`End date for ${name}`} value={d.endsOn} disabled={saved} onChange={(e) => set({ endsOn: e.target.value })} />
      </td>
      <td {...td("renewal")}>
        <select
          className={`${own.bulkInput} ${own.bulkSelect}`}
          aria-label={`Renewal for ${name}`}
          value={d.renewal}
          disabled={saved}
          onChange={(e) => set({ renewal: e.target.value as Renewal })}
        >
          <option value="auto">Automatic</option>
          <option value="manual">By agreement</option>
          <option value="none">None</option>
        </select>
      </td>
      <td {...td("months")}>
        <input
          className={`${own.bulkInput} ${own.bulkNumber}`}
          aria-label={`Renewal term in months for ${name}`}
          inputMode="numeric"
          value={d.term}
          disabled={saved}
          onChange={(e) => set({ term: e.target.value })}
        />
      </td>
      <td {...td("notice")}>
        <input
          className={`${own.bulkInput} ${own.bulkNumber}`}
          aria-label={`Notice period in days for ${name}`}
          inputMode="numeric"
          value={d.noticeDays}
          disabled={saved}
          onChange={(e) => set({ noticeDays: e.target.value })}
        />
      </td>
      <td {...td("save", styles.actionCell)}>
        {saved ? (
          <span className={own.saved} title="Saved">
            <IconCheck size={16} />
            <span className="visually-hidden">Saved</span>
          </span>
        ) : (
          <IconButton
            size="sm"
            variant="secondary"
            label={`Save the contract for ${name}`}
            icon={<IconCheck size={16} />}
            loading={pending}
            disabled={!d.startsOn}
            onClick={save}
          />
        )}
      </td>
    </tr>
  );
}
