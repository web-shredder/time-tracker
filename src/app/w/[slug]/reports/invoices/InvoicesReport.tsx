"use client";

import type { invoiceReport, ReportRow } from "@/domain/invoices/report";
import { formatCurrency } from "@/domain/invoices/totals";
import { EmptyState } from "@/ui/EmptyState";
import { Table, type TableColumn } from "@/ui/Table";
import { SplitBar } from "../_parts/charts";
import { MonthRangeControl } from "../_parts/controls";
import { monthName } from "../_parts/format";
import styles from "../reports.module.css";

type Report = ReturnType<typeof invoiceReport>;

export function InvoicesReport({ fromMonth, toMonth, today, currency, report }: { fromMonth: string; toMonth: string; today: string; currency: string; report: Report }) {
  const money = (c: number) => (c ? formatCurrency(c, currency) : "");
  const period = fromMonth === toMonth ? monthName(fromMonth) : `${monthName(fromMonth)} to ${monthName(toMonth)}`;
  const max = Math.max(1, ...report.months.map((m) => Math.max(m.invoicedCents, m.collectedCents)));
  const maxClient = Math.max(1, ...report.clients.map((m) => Math.max(m.invoicedCents, m.collectedCents)));
  const days = (d: number | null) => (d === null ? "" : `${d.toLocaleString("en-US")} days`);
  const cols = (name: string, bar: number, first: (r: ReportRow) => React.ReactNode): TableColumn<ReportRow>[] => [
    { key: "name", header: name, render: first },
    { key: "invoiced", header: "Invoiced", width: 130, numeric: true, render: (r) => money(r.invoicedCents) },
    { key: "collected", header: "Collected", width: 130, numeric: true, render: (r) => money(r.collectedCents) },
    {
      key: "bar",
      header: "Collected of invoiced",
      label: "Collected of invoiced",
      width: 150,
      hide: "tablet",
      render: (r) => <SplitBar total={Math.max(r.invoicedCents, r.collectedCents)} part={Math.min(r.collectedCents, Math.max(r.invoicedCents, r.collectedCents))} max={bar} label={`${money(r.collectedCents) || "$0"} collected, ${money(r.invoicedCents) || "$0"} invoiced`} />,
    },
    { key: "outstanding", header: "Outstanding", width: 130, numeric: true, render: (r) => money(r.outstandingCents) },
    { key: "off", header: "Written off", width: 120, numeric: true, hide: "desktop", render: (r) => money(r.writtenOffCents) },
    { key: "days", header: "Average days to pay", width: 160, numeric: true, render: (r) => days(r.daysToPay) },
  ];
  const footer = {
    name: "Total",
    invoiced: money(report.total.invoicedCents),
    collected: money(report.total.collectedCents),
    outstanding: money(report.total.outstandingCents),
    off: money(report.total.writtenOffCents),
    days: days(report.total.daysToPay),
  };
  return (
    <section className={styles.report}>
      <header className={styles.head}>
        <div className={styles.titleBlock}>
          <h1 className={styles.title}>Invoices</h1>
          <p className={styles.meta}>{period}</p>
        </div>
        <div className={styles.controls}>
          <MonthRangeControl fromMonth={fromMonth} toMonth={toMonth} today={today} />
        </div>
      </header>
      {report.total.invoices === 0 && report.total.collectedCents === 0 ? (
        <EmptyState title={`No sent invoices in ${period}`} description="Invoiced counts invoices by their issue date; collected counts payments by the date received." />
      ) : (
        <>
          <p className={styles.summary}>
            {money(report.total.invoicedCents) || "$0"} invoiced and {money(report.total.collectedCents) || "$0"} collected in {period}.
            {report.total.outstandingCents ? ` ${money(report.total.outstandingCents)} of it is still due.` : ""}
            {report.total.daysToPay !== null ? ` Paid invoices took ${days(report.total.daysToPay)} on average.` : ""}
          </p>
          <section className={styles.section} aria-labelledby="inv-months">
            <div className={styles.sectionHead}>
              <h2 id="inv-months" className={styles.sectionTitle}>By month</h2>
              <p className={styles.sectionNote}>Invoiced by issue date; collected by the date a payment was received; outstanding and written off on the invoices issued that month.</p>
            </div>
            <Table tableKey="report-invoices-months" columns={cols("Month", max, (r) => monthName(r.key))} rows={report.months} rowKey={(r) => r.key} footer={footer} />
          </section>
          <section className={styles.section} aria-labelledby="inv-clients">
            <div className={styles.sectionHead}>
              <h2 id="inv-clients" className={styles.sectionTitle}>By client</h2>
            </div>
            <Table tableKey="report-invoices-clients" columns={cols("Client", maxClient, (r) => r.label)} rows={report.clients} rowKey={(r) => r.key} footer={footer} />
          </section>
        </>
      )}
    </section>
  );
}
