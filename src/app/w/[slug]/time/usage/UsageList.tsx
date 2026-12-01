"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import type { Role } from "@/lib/session";
import { deleteUsage } from "@/server/usage/actions";
import type { UsageFormData } from "@/server/usage/form-data";
import type { UsageRow } from "@/server/usage/rows";
import { AsanaMark } from "@/ui/AsanaMark";
import { Button } from "@/ui/Button";
import { EmptyState } from "@/ui/EmptyState";
import { Input } from "@/ui/Field";
import { IconButton } from "@/ui/IconButton";
import { IconAdd, IconBack, IconDelete } from "@/ui/icons";
import { Logo } from "@/ui/Logo";
import { Select } from "@/ui/Select";
import { Table, type TableColumn } from "@/ui/Table";
import { Tooltip } from "@/ui/Tooltip";
import { useRun } from "../../_manage/shared";
import manage from "../../_manage/manage.module.css";
import { AddUsageDialog } from "../../_usage/AddUsageDialog";
import { aiMoney, formatTokens, usageHref, type UsageFilter } from "../../_usage/format";
import styles from "../../_usage/usage.module.css";

function day(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

const full = (n: number) => n.toLocaleString("en-US");

export function UsageList({
  slug,
  role,
  viewerId,
  today,
  filter,
  rows,
  form,
  narrowed = false,
  logos = {},
}: {
  slug: string;
  role: Role;
  viewerId: string;
  today: string;
  filter: UsageFilter;
  rows: UsageRow[];
  form: UsageFormData;
  /** The list is narrowed further by a link from a report (task, group, person or Asana task). */
  narrowed?: boolean;
  /** Client logo URLs by client id. */
  logos?: Record<string, string | null>;
}) {
  const router = useRouter();
  const { run } = useRun();
  const [adding, setAdding] = useState(false);
  const owner = role === "owner";
  const go = (next: Partial<UsageFilter>) => router.push(usageHref(slug, { ...filter, ...next }));

  // Filter choices: the projects the person can add to, and those in the rows.
  const { clients, projects, models } = useMemo(() => {
    const c = new Map<string, string>();
    const p = new Map<string, { label: string; clientId: string | null }>();
    for (const r of rows) {
      c.set(r.clientId, r.clientName);
      p.set(r.projectId, { label: `${r.clientName}, ${r.projectName}`, clientId: r.clientId });
    }
    const mset = new Set([...form.models, ...rows.map((r) => r.model)]);
    return {
      clients: [...c].sort((a, b) => a[1].localeCompare(b[1])),
      projects: [...p].filter(([, v]) => !filter.client || v.clientId === filter.client).sort((a, b) => a[1].label.localeCompare(b[1].label)),
      models: [...mset].sort(),
    };
  }, [rows, form.models, filter.client]);

  const totals = rows.reduce(
    (t, r) => ({
      requests: t.requests + r.requests,
      input: t.input + r.inputTokens + r.cachedInputTokens,
      output: t.output + r.outputTokens,
      cost: t.cost + (r.costCents ?? 0),
      unpriced: t.unpriced + (r.priced === false ? 1 : 0),
    }),
    { requests: 0, input: 0, output: 0, cost: 0, unpriced: 0 },
  );

  const canDelete = (r: UsageRow) => r.source === "manual" && (role === "owner" || role === "admin" || role === "manager" || r.memberId === viewerId);

  const columns: TableColumn<UsageRow>[] = [
    { key: "date", header: "Date", width: 76, render: (r) => <span className={styles.figure}>{day(r.entryDate)}</span> },
    {
      key: "project",
      header: "Project",
      render: (r) => (
        <div className={styles.cellName}>
          <Logo name={r.clientName} src={logos[r.clientId] ?? null} size={20} colorKey={r.clientId} />
          <span className={styles.cellText}>
            {r.clientName} <span className={styles.secondary}>{r.projectName}</span>
          </span>
        </div>
      ),
    },
    { key: "task", header: "Task", width: 150, hide: "narrow", render: (r) => <span className={styles.cellText}>{r.taskName}</span> },
    {
      key: "model",
      header: "Model",
      width: 170,
      render: (r) => (
        <div className={styles.cellText}>
          {r.model}
          {r.agentName ? <span className={`${styles.small} ${styles.secondary}`}> {r.agentName}</span> : null}
        </div>
      ),
    },
    {
      key: "in",
      header: "Tokens in",
      numeric: true,
      width: 96,
      render: (r) => (
        <Tooltip label={`${full(r.inputTokens)} input, ${full(r.cachedInputTokens)} cached input, ${full(r.requests)} ${r.requests === 1 ? "request" : "requests"}`}>
          <span className={styles.figure} tabIndex={0}>
            {formatTokens(r.inputTokens + r.cachedInputTokens)}
          </span>
        </Tooltip>
      ),
    },
    { key: "out", header: "Tokens out", numeric: true, width: 96, render: (r) => <span className={styles.figure}>{formatTokens(r.outputTokens)}</span> },
    {
      key: "note",
      header: "Note",
      width: 220,
      hide: "phone",
      render: (r) => (
        <div className={styles.noteCell}>
          {r.asanaTaskGid ? (
            <a
              href={`https://app.asana.com/0/0/${r.asanaTaskGid}`}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Open the Asana task ${r.asanaTaskName ?? ""}`}
              onClick={(e) => e.stopPropagation()}
            >
              <AsanaMark size={14} />
            </a>
          ) : null}
          <span className={styles.cellText}>{r.note || r.asanaTaskName || ""}</span>
        </div>
      ),
    },
    ...(owner
      ? [
          {
            key: "cost",
            header: "Cost",
            numeric: true,
            width: 90,
            render: (r: UsageRow) =>
              r.priced === false ? (
                <Tooltip label={`No price for ${r.model} on this date. Add one in Settings, AI models.`}>
                  <span className={styles.faint} tabIndex={0}>
                    No price
                  </span>
                </Tooltip>
              ) : (
                <span className={styles.figure}>{aiMoney(r.costCents ?? 0)}</span>
              ),
          } satisfies TableColumn<UsageRow>,
        ]
      : []),
    {
      key: "actions",
      header: "",
      label: "Actions",
      width: 56,
      fixed: true,
      render: (r) =>
        canDelete(r) ? (
          <IconButton
            label="Delete AI usage entry"
            icon={<IconDelete />}
            size="sm"
            onClick={() => run(() => deleteUsage(slug, r.id), { success: "AI usage entry deleted.", onOk: () => router.refresh() })}
          />
        ) : null,
    },
  ];

  return (
    <div className={manage.page}>
      <Link href={`/w/${slug}/time`} className={manage.back}>
        <IconBack />
        Time
      </Link>
      <div className={manage.head}>
        <div className={manage.titleBlock}>
          <h1 className={manage.title}>AI usage</h1>
          <p className={manage.subtitle}>Tokens AI models used on client work, beside the hours people logged.</p>
        </div>
        <div className={manage.actions}>
          <Button variant="primary" icon={<IconAdd />} onClick={() => setAdding(true)} disabled={form.projects.length === 0}>
            Add AI usage
          </Button>
        </div>
      </div>

      <div className={manage.toolbar}>
        <div className={manage.filters}>
          <Input type="date" aria-label="From" value={filter.from} onChange={(e) => e.target.value && go({ from: e.target.value })} />
          <Input type="date" aria-label="To" value={filter.to} onChange={(e) => e.target.value && go({ to: e.target.value })} />
          <Select
            aria-label="Client"
            value={filter.client ?? ""}
            onChange={(e) => go({ client: e.target.value || null, project: null })}
            options={[{ value: "", label: "All clients" }, ...clients.map(([id, name]) => ({ value: id, label: name }))]}
          />
          <Select
            aria-label="Project"
            value={filter.project ?? ""}
            onChange={(e) => go({ project: e.target.value || null })}
            options={[{ value: "", label: "All projects" }, ...projects.map(([id, v]) => ({ value: id, label: v.label }))]}
          />
          {narrowed ? (
            <Link href={usageHref(slug, filter)} className={manage.actionLink}>
              Show all tasks and people
            </Link>
          ) : null}
          <Select
            aria-label="Model"
            value={filter.model ?? ""}
            onChange={(e) => go({ model: e.target.value || null })}
            options={[{ value: "", label: "All models" }, ...models.map((m) => ({ value: m, label: m }))]}
          />
        </div>
      </div>

      {rows.length === 0 ? (
        <EmptyState
          title="No AI usage in this range"
          description="Agents and scripts post usage with an API token, or add it here by hand."
          action={
            form.projects.length ? (
              <Button icon={<IconAdd />} onClick={() => setAdding(true)}>
                Add AI usage
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <div className={styles.summary}>
            <div className={styles.summaryItem}>
              <span className={styles.summaryValue}>{full(totals.requests)}</span>
              <span className={styles.summaryLabel}>Requests</span>
            </div>
            <div className={styles.summaryItem}>
              <span className={styles.summaryValue}>{formatTokens(totals.input)}</span>
              <span className={styles.summaryLabel}>Tokens in</span>
            </div>
            <div className={styles.summaryItem}>
              <span className={styles.summaryValue}>{formatTokens(totals.output)}</span>
              <span className={styles.summaryLabel}>Tokens out</span>
            </div>
            {owner ? (
              <div className={styles.summaryItem}>
                <span className={styles.summaryValue}>{aiMoney(totals.cost)}</span>
                <span className={styles.summaryLabel}>{totals.unpriced ? `Cost, ${totals.unpriced} without a price` : "Cost"}</span>
              </div>
            ) : null}
          </div>
          <div className={styles.wideOnly}>
            <Table tableKey="ai-usage" columns={columns} rows={rows} rowKey={(r) => r.id} />
          </div>
          {/* Phones: one stacked row per entry instead of the table. */}
          <ul className={styles.phoneList} aria-label="AI usage entries">
            {rows.map((r) => (
              <li key={r.id} className={styles.phoneRow}>
                <div className={styles.phoneLine}>
                  <span className={styles.figure}>{day(r.entryDate)}</span>
                  <Logo name={r.clientName} src={logos[r.clientId] ?? null} size={16} colorKey={r.clientId} />
                  <span className={styles.cellText}>
                    {r.clientName} <span className={styles.secondary}>{r.projectName}</span>
                  </span>
                </div>
                <div className={`${styles.phoneLine} ${styles.secondary}`}>
                  <span className={styles.cellText}>
                    {r.model}, {formatTokens(r.inputTokens + r.cachedInputTokens)} in, {formatTokens(r.outputTokens)} out
                    {owner ? `, ${r.priced === false ? "no price" : aiMoney(r.costCents ?? 0)}` : ""}
                  </span>
                </div>
                {r.note || r.asanaTaskName ? <div className={`${styles.phoneLine} ${styles.small}`}>{r.note || r.asanaTaskName}</div> : null}
              </li>
            ))}
          </ul>
        </>
      )}

      {adding ? <AddUsageDialog slug={slug} open onClose={() => setAdding(false)} data={form} today={today} projectId={filter.project} onSaved={() => router.refresh()} /> : null}
    </div>
  );
}
