"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Role } from "@/lib/session";
import styles from "../reports.module.css";

const REPORTS: { key: string; label: string; manager: boolean; admin?: boolean }[] = [
  { key: "retainers", label: "Retainers", manager: true },
  // Fixed-fee and hourly projects against their hours budgets.
  { key: "projects", label: "Projects", manager: true },
  { key: "renewals", label: "Renewals", manager: true },
  { key: "time", label: "Time", manager: false },
  { key: "capacity", label: "Capacity", manager: false },
  { key: "efficiency", label: "Efficiency", manager: true },
  // Expected hours from open Asana tasks: owner, admin, and managers for their projects.
  { key: "forecast", label: "Forecast", manager: true },
  // A member opens Trends on Team health, their own row.
  { key: "trends", label: "Trends", manager: false },
  // Amounts billed per project and month: owner and admin.
  { key: "billing", label: "Billing", manager: true, admin: true },
];

// Expenses by person, project, category or client: owner, admin and managers, while the Expenses
// module is on. Kept out of REPORTS so reportsFor and the list with the module off stay as they were.
const EXPENSES_REPORT = { key: "expenses", label: "Expenses" };
// Invoiced, collected and outstanding: owner and admin, while the Invoices module is on.
const INVOICES_REPORT = { key: "invoices", label: "Invoices" };

/** Which reports a role opens: a member opens Time, Capacity and Trends (their own row). */
export function reportsFor(role: Role): string[] {
  return REPORTS.filter((r) => (!r.manager || role !== "member") && (!r.admin || role === "owner" || role === "admin")).map((r) => r.key);
}

/** The reports' sub-navigation: a segmented row of links, the current one raised (Trends included). */
export function ReportNav({ slug, role, expenses = false, invoices = false }: { slug: string; role: Role; expenses?: boolean; invoices?: boolean }) {
  const pathname = usePathname();
  const allowed = reportsFor(role);
  const shown: { key: string; label: string }[] = REPORTS.filter((r) => allowed.includes(r.key));
  if (expenses && role !== "member") shown.push(EXPENSES_REPORT);
  if (invoices && (role === "owner" || role === "admin")) shown.push(INVOICES_REPORT);
  return (
    <nav className={styles.subnav} aria-label="Reports">
      {shown.map((r) => {
        const href = `/w/${slug}/reports/${r.key}`;
        const current = pathname === href || pathname?.startsWith(`${href}/`);
        return (
          <Link key={r.key} href={href} className={styles.subnavLink} aria-current={current ? "page" : undefined}>
            {r.label}
          </Link>
        );
      })}
    </nav>
  );
}
