"use client";

import Link from "next/link";
import { Fragment, useState, type ReactNode } from "react";
import type { ClientFlagKind, ClientHealthRow } from "@/domain/trends/clients";
import { TERMS_HISTORY_FROM } from "@/domain/trends/range";
import type { Role } from "@/lib/session";
import type { ClientTrends } from "@/server/reports/trends/clients";
import { HeadCell, SizedTable } from "@/ui/columns/SizedTable";
import { Truncate } from "@/ui/columns/Truncate";
import { useColumnSizing, type ColumnSizing, type ColumnSpec } from "@/ui/columns/useColumnSizing";
import { EmptyState } from "@/ui/EmptyState";
import { IconNext, IconNoticeSoon, IconOver, IconTime, IconUnder } from "@/ui/icons";
import { Logo } from "@/ui/Logo";
import { ContractStatus } from "../../../_contracts/ContractStatus";
import { formatDate } from "../../../_manage/shared";
import { ReportQuery } from "../../_parts/controls";
import { entriesHref, hours, hoursWhole, money, monthName, monthShort, percent } from "../../_parts/format";
import { Sparkline } from "../_parts/TrendCharts";
import { TrendsHead } from "../_parts/TrendsHead";
import { useQueryNav } from "../../_parts/controls";
import { Switch } from "@/ui/Switch";
import styles from "../../reports.module.css";
import own from "../trends.module.css";
import { Tooltip } from "@/ui/Tooltip";
import { aiMoney, usageHref } from "../../../_usage/format";

const FLAG_ICON: Record<ClientFlagKind, ReactNode> = {
  over: <IconOver size={16} />,
  quiet: <IconTime size={16} />,
  contract: <IconNoticeSoon size={16} />,
  fee: <IconUnder size={16} />,
  hours: <IconUnder size={16} />,
};

/**
 * The client takes the free space; the reason it needs attention comes next, so the first
 * screen says who and why. The sparkline and the share give way first.
 */
const COLUMNS: ColumnSpec[] = [
  { key: "expand", width: 36, sticky: true, resizable: false },
  { key: "client", min: 180, sticky: true },
  { key: "flag", width: 280, min: 160, hide: "phone" },
  { key: "spark", width: 148, hide: "tablet" },
  { key: "hours", width: 120, phoneWidth: 96 },
  { key: "fee", width: 124, hide: "narrow" },
  { key: "over", width: 104, hide: "desktop" },
  { key: "share", width: 88, hide: "wide" },
  { key: "ai", width: 116, hide: "wide" },
  { key: "last", width: 104, hide: "tablet" },
  { key: "contract", width: 128, hide: "wide" },
];

export function ClientHealth(props: { slug: string; role: Role; trends: ClientTrends }) {
  return (
    <ReportQuery>
      <Clients {...props} />
    </ReportQuery>
  );
}

function signed(share: number): string {
  const p = Math.round(share * 100);
  return `${p > 0 ? "+" : p < 0 ? "−" : ""}${Math.abs(p)}%`;
}

function Clients({ slug, role, trends }: { slug: string; role: Role; trends: ClientTrends }) {
  const { go } = useQueryNav();
  const { health, range, logos } = trends;
  const sizing = useColumnSizing("trends.clients", COLUMNS);
  const rows = health.rows;
  const months = rows[0]?.months ?? [];
  const flagged = rows.filter((r) => r.flags.length > 0);
  const imported = health.importedMonths.some((m) => m < TERMS_HISTORY_FROM);
  const first = months[0]?.month;
  const last = months.at(-1)?.month;
  const meta = first && last ? `${monthName(first)} to ${monthName(last)}, against ${monthName(health.priorFrom)} to ${monthName(health.priorTo)}.` : "";

  return (
    <section className={`${styles.report} ${styles.vizScope}`}>
      <TrendsHead
        slug={slug}
        screen="clients"
        role={role}
        title="Client health"
        meta={meta}
        range={range}
        extra={
          trends.hasParents ? (
            <Switch checked={trends.children !== null} onChange={(on) => go({ rollup: on ? "1" : null })} label="Roll up to parent" text="Roll up to parent" />
          ) : null
        }
      />
      {rows.length === 0 ? (
        <EmptyState title="No active clients" description="Client health lists active clients with retainer, fixed-fee or hourly projects." />
      ) : (
        <>
          <p className={own.attention}>
            {flagged.length === 0 ? (
              <>None of the {rows.length} active clients has a flag in this range.</>
            ) : (
              <>
                <span className={styles.mark}>
                  {flagged.length} of {rows.length} clients
                </span>{" "}
                {flagged.length === 1 ? "needs" : "need"} attention:{" "}
                {flagged.slice(0, 4).map((r, i) => (
                  <Fragment key={r.clientId}>
                    {i > 0 ? (i === Math.min(flagged.length, 4) - 1 ? " and " : ", ") : null}
                    <span className={own.attentionName}>{r.clientName}</span> ({r.flags[0].text.charAt(0).toLowerCase() + r.flags[0].text.slice(1)})
                  </Fragment>
                ))}
                {flagged.length > 4 ? `, and ${flagged.length - 4} more` : ""}.
              </>
            )}
          </p>
          <SizedTable sizing={sizing} cardClassName={styles.card} className={styles.table} caption="Client health">
            <thead>
              <tr>
                <HeadCell sizing={sizing} col="expand" label="Details">
                  <span className="visually-hidden">Details</span>
                </HeadCell>
                <HeadCell sizing={sizing} col="client" label="Client">
                  Client
                </HeadCell>
                <HeadCell sizing={sizing} col="flag" label="Needs attention">
                  Needs attention
                </HeadCell>
                <HeadCell sizing={sizing} col="spark" label="Hours by month">
                  Hours by month
                </HeadCell>
                <HeadCell sizing={sizing} col="hours" label="Hours" className={styles.num}>
                  Hours, change
                </HeadCell>
                <HeadCell sizing={sizing} col="fee" label="Fee per hour" className={styles.num}>
                  Fee per hour
                </HeadCell>
                <HeadCell sizing={sizing} col="over" label="Months over" className={styles.num}>
                  Over, last 6
                </HeadCell>
                <HeadCell sizing={sizing} col="share" label="Share of hours" className={styles.num}>
                  Share
                </HeadCell>
                <HeadCell sizing={sizing} col="ai" label="AI share of work" className={styles.num}>
                  AI share of work
                </HeadCell>
                <HeadCell sizing={sizing} col="last" label="Days since last entry" className={styles.num}>
                  Last entry
                </HeadCell>
                <HeadCell sizing={sizing} col="contract" label="Contract">
                  Contract
                </HeadCell>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <ClientRow
                  key={r.clientId}
                  slug={slug}
                  row={r}
                  logo={logos[r.clientId] ?? null}
                  sizing={sizing}
                  subRows={trends.children?.[r.clientId]}
                  logos={logos}
                />
              ))}
            </tbody>
          </SizedTable>
          <p className={styles.note}>
            Hours are the range against the same number of months before it. Fee per hour is fees over hours on client work in{" "}
            {health.lastComplete ? monthName(health.lastComplete) : "the last complete month"}, with its average over the six months before. Over, last 6:
            complete months in which a retainer used more than its hours. Share: the client&apos;s part of the agency&apos;s hours on client work.
            {imported
              ? ` Months before ${monthName(TERMS_HISTORY_FROM)} use each retainer's current allotment: the previous system kept no history of terms.`
              : ""}
          </p>
        </>
      )}
    </section>
  );
}

function ClientRow({
  slug,
  row,
  logo,
  sizing,
  subRows,
  logos,
  child,
  own: isOwn,
}: {
  slug: string;
  row: ClientHealthRow;
  logo: string | null;
  sizing: ColumnSizing;
  /** Rolled up: the parent's own row and its children's, shown under it when open. */
  subRows?: ClientHealthRow[];
  logos?: Record<string, string | null>;
  child?: boolean;
  /** This child row is the parent's own projects. */
  own?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const td = sizing.cell;
  const id = `client-health-${row.clientId}`;
  return (
    <>
      <tr className={`${open ? styles.openRow : ""} ${child ? styles.childRow : ""}`}>
        <td {...td("expand")}>
          <button
            type="button"
            className={styles.expand}
            aria-expanded={open}
            aria-controls={id}
            aria-label={subRows ? `Clients, months and projects for ${row.clientName}` : `Months and projects for ${row.clientName}`}
            onClick={() => setOpen((o) => !o)}
          >
            <IconNext size={16} />
          </button>
        </td>
        <td {...td("client")}>
          <span className={styles.nameCell}>
            <Logo name={row.clientName} src={logo} colorKey={row.clientId} size={20} />
            <span className={styles.nameStack}>
              <span className={styles.nameCell}>
                <Truncate text={row.clientName} />
                {isOwn ? <span className={styles.ownNote}>own projects</span> : null}
              </span>
              {row.flags[0] ? <span className={styles.phoneOnly}>{row.flags[0].text}</span> : null}
            </span>
          </span>
        </td>
        <td {...td("flag")}>
          {row.flags[0] ? (
            <span className={own.flag}>
              {FLAG_ICON[row.flags[0].kind]}
              <Truncate text={row.flags.map((f) => f.text).join("; ")}>{row.flags[0].text}</Truncate>
              {row.flags.length > 1 ? <span className={own.flagMore}>+{row.flags.length - 1}</span> : null}
            </span>
          ) : null}
        </td>
        <td {...td("spark")}>
          <Sparkline
            values={row.months.map((m) => m.minutes)}
            partialLast
            width={128}
            label={`${row.clientName} hours by month: ${row.months.map((m) => `${monthShort(m.month)} ${hoursWhole(m.minutes)}`).join(", ")}`}
          />
        </td>
        <td {...td("hours", styles.num)}>
          {row.minutes > 0 ? (
            <Link className={styles.figureLink} href={entriesHref(slug, row.filter)}>
              {hoursWhole(row.minutes)}
            </Link>
          ) : null}
          {row.change !== null ? <span className={own.deltaFlat}>{signed(row.change)}</span> : null}
        </td>
        <td {...td("fee", styles.num)}>
          {row.feePerHourNowCents !== null ? (
            <span className={own.twoLine}>
              <span>{money(row.feePerHourNowCents)}</span>
              {row.feePerHourAverageCents !== null ? <span>average {money(row.feePerHourAverageCents)}</span> : null}
            </span>
          ) : null}
        </td>
        <td {...td("over", styles.num)}>{row.monthsWithAllotment > 0 ? `${row.monthsOver} of ${row.monthsWithAllotment}` : null}</td>
        <td {...td("share", styles.num)}>{row.agencyShare !== null && row.agencyShare > 0 ? percent(row.agencyShare) : null}</td>
        <td {...td("ai", styles.num)}>
          {row.ai.requests > 0 ? (
            <Tooltip
              label={
                row.ai.costCents !== null
                  ? `${aiMoney(row.ai.costCents)} of AI cost, ${row.ai.share !== null ? percent(row.ai.share) : "none"} of the client's cost`
                  : `${row.ai.requests.toLocaleString("en-US")} AI requests in the range`
              }
            >
              <Link className={styles.figureLink} href={usageHref(slug, { from: row.filter.from, to: row.filter.to, client: child || !subRows?.length ? row.clientId : null })}>
                {row.ai.share !== null ? percent(row.ai.share) : `${row.ai.requests.toLocaleString("en-US")} requests`}
              </Link>
            </Tooltip>
          ) : null}
        </td>
        <td {...td("last", styles.num)}>
          {row.daysSinceLastEntry !== null ? (
            <span title={row.lastEntryOn ? formatDate(row.lastEntryOn) : undefined}>
              {row.daysSinceLastEntry === 0 ? "Today" : `${row.daysSinceLastEntry} ${row.daysSinceLastEntry === 1 ? "day" : "days"}`}
            </span>
          ) : null}
        </td>
        <td {...td("contract")}>
          {row.contract ? (
            <Link className={styles.contractCell} href={`/w/${slug}/projects/${row.contract.projectId}?tab=contract`}>
              <span className={styles.contractDate}>{row.contract.endsOn ? formatDate(row.contract.endsOn) : "No end"}</span>
              <ContractStatus status={row.contract.status} compact />
            </Link>
          ) : null}
        </td>
      </tr>
      {open ? (
        <tr className={styles.detailsRow}>
          <td colSpan={sizing.visibleColumns} id={id}>
            <div className={own.detailsTables}>
              <table className={own.miniTable}>
                <caption className="visually-hidden">{row.clientName} by month</caption>
                <thead>
                  <tr>
                    <th scope="col">Month</th>
                    <th scope="col">Hours</th>
                    <th scope="col">Billable hours</th>
                    <th scope="col">Fees</th>
                    <th scope="col">Fee per hour</th>
                    <th scope="col">Over or under</th>
                  </tr>
                </thead>
                <tbody>
                  {[...row.months].reverse().map((m) => (
                    <tr key={m.month}>
                      <td>
                        {monthName(m.month)}
                        {m.partial ? <span className={styles.faint}>, to date</span> : null}
                      </td>
                      <td>
                        {m.minutes > 0 ? (
                          <Link className={styles.figureLink} href={entriesHref(slug, m.filter)}>
                            {hours(m.minutes)}
                          </Link>
                        ) : null}
                      </td>
                      <td>{m.billableMinutes > 0 ? hours(m.billableMinutes) : null}</td>
                      <td>{m.feeCents > 0 ? money(m.feeCents) : null}</td>
                      <td>{m.feePerHourCents !== null ? money(m.feePerHourCents) : null}</td>
                      <td>{m.overUnderMinutes !== null && !m.partial ? `${m.overUnderMinutes > 0 ? "+" : m.overUnderMinutes < 0 ? "−" : ""}${hours(Math.abs(m.overUnderMinutes))}` : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <table className={own.miniTable}>
                <caption className="visually-hidden">{row.clientName} projects</caption>
                <thead>
                  <tr>
                    <th scope="col">Project</th>
                    <th scope="col">Hours in range</th>
                  </tr>
                </thead>
                <tbody>
                  {row.projects.map((p) => (
                    <tr key={p.projectId}>
                      <td>
                        <Link className={styles.inlineLink} href={`/w/${slug}/projects/${p.projectId}`}>
                          {p.projectName}
                        </Link>
                      </td>
                      <td>
                        {p.minutes > 0 ? (
                          <Link className={styles.figureLink} href={entriesHref(slug, p.filter)}>
                            {hours(p.minutes)}
                          </Link>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {row.flags.length > 1 ? (
                <p className={styles.note}>Flags: {row.flags.map((f) => f.text).join("; ")}.</p>
              ) : null}
            </div>
          </td>
        </tr>
      ) : null}
      {open && subRows
        ? subRows.map((r) => (
            <ClientRow
              key={`sub-${r.clientId}`}
              slug={slug}
              row={r}
              logo={logos?.[r.clientId] ?? null}
              sizing={sizing}
              child
              own={r.clientId === row.clientId}
            />
          ))
        : null}
    </>
  );
}
