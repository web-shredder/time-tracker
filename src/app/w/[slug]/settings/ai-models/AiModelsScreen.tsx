"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import {
  addAssistantModelPrices,
  addModelPrice,
  deleteModelPrice,
  setAssistantUsageTarget,
  setUsageMarkup,
  type PriceRow,
  type UsageSettings,
} from "@/server/usage/actions";
import { Button } from "@/ui/Button";
import { Field, Input } from "@/ui/Field";
import { IconButton } from "@/ui/IconButton";
import { IconBack, IconDelete } from "@/ui/icons";
import { Select } from "@/ui/Select";
import { FormError, useRun } from "../../_manage/shared";
import manage from "../../_manage/manage.module.css";
import { parsePerMillion, perMillion } from "../../_usage/format";
import styles from "../../_usage/usage.module.css";

type Internal = { id: string; name: string; tasks: { id: string; name: string }[] };

function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section className={manage.section}>
      <div className={manage.sectionHead}>
        <h2 className={manage.sectionTitle}>{title}</h2>
        {note ? <p className={manage.note}>{note}</p> : null}
      </div>
      <div className={manage.sectionBody}>{children}</div>
    </section>
  );
}

function dateName(d: string): string {
  if (d <= "2000-01-01") return "From the start";
  return new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export function AiModelsScreen({
  slug,
  prices,
  settings,
  canSetAssistant,
  unpricedModels,
  internal,
}: {
  slug: string;
  prices: PriceRow[];
  settings: UsageSettings;
  canSetAssistant: boolean;
  unpricedModels: string[];
  internal: Internal[];
}) {
  const router = useRouter();
  const { run, pending } = useRun();
  const today = new Date().toISOString().slice(0, 10);
  const [model, setModel] = useState(unpricedModels[0] ?? "");
  const [provider, setProvider] = useState("");
  const [inPrice, setInPrice] = useState("");
  const [outPrice, setOutPrice] = useState("");
  const [cachedPrice, setCachedPrice] = useState("");
  const [from, setFrom] = useState(today);
  const [error, setError] = useState<string | null>(null);
  const [markup, setMarkup] = useState(settings.markupPercent === null ? "" : String(settings.markupPercent));
  const [markupError, setMarkupError] = useState<string | null>(null);
  const [targetProject, setTargetProject] = useState(settings.assistantProjectId ?? "");
  const [targetTask, setTargetTask] = useState(settings.assistantTaskId ?? "");
  const targetTasks = internal.find((p) => p.id === targetProject)?.tasks ?? [];

  function addPrice() {
    const i = parsePerMillion(inPrice);
    const o = parsePerMillion(outPrice);
    const c = cachedPrice.trim() === "" ? 0 : parsePerMillion(cachedPrice);
    if (i === null || o === null || c === null) return setError("Enter dollar prices per million tokens, like 3 or 0.30.");
    setError(null);
    run(
      () => addModelPrice(slug, { model, provider, inputPerMillionCents: i, outputPerMillionCents: o, cachedInputPerMillionCents: c, effectiveFrom: from }),
      {
        success: `Price added for ${model.trim()}.`,
        onError: setError,
        onOk: () => {
          setInPrice("");
          setOutPrice("");
          setCachedPrice("");
          router.refresh();
        },
      },
    );
  }

  function saveMarkup() {
    const t = markup.trim().replace(/%$/, "");
    const value = t === "" ? null : Number(t);
    if (value !== null && !Number.isFinite(value)) return setMarkupError("Enter a percent, like 20, or leave it empty.");
    setMarkupError(null);
    run(() => setUsageMarkup(slug, value), { success: value === null ? "AI usage is not billed." : `Markup set to ${value}%.`, onError: setMarkupError, onOk: () => router.refresh() });
  }

  function saveTarget() {
    const target = targetProject && targetTask ? { projectId: targetProject, taskId: targetTask } : null;
    run(() => setAssistantUsageTarget(slug, target), {
      success: target ? "The assistant's usage is recorded on that project." : "The assistant's usage is not recorded.",
      onOk: () => router.refresh(),
    });
  }

  return (
    <div className={manage.page}>
      <Link href={`/w/${slug}/settings`} className={manage.back}>
        <IconBack />
        Settings
      </Link>
      <div className={manage.head}>
        <div className={manage.titleBlock}>
          <h1 className={manage.title}>AI models</h1>
          <p className={manage.subtitle}>
            Each AI usage entry is priced from this list on its date. Only owners see what AI usage cost.
          </p>
        </div>
      </div>
      <div className={manage.sections}>
        <Section
          title="Prices"
          note="Dollars per million tokens. A price applies from its date until the model's next price. Changing a price reprices the entries it covers, except in closed months."
        >
          {unpricedModels.length ? (
            <p className={manage.note}>
              No price yet for {unpricedModels.join(", ")}. Their usage entries count $0 until you add one.
            </p>
          ) : null}
          {prices.length ? (
            <div className={styles.tableScroll}>
              <table className={styles.plainTable}>
                <thead>
                  <tr>
                    <th>Model</th>
                    <th className={styles.num}>Input</th>
                    <th className={styles.num}>Output</th>
                    <th className={styles.num}>Cached input</th>
                    <th>From</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {prices.map((p) => (
                    <tr key={p.id}>
                      <td>
                        <div className={styles.cellText}>{p.model}</div>
                        {p.provider ? <div className={`${styles.small} ${styles.secondary}`}>{p.provider}</div> : null}
                      </td>
                      <td className={styles.num}>{perMillion(p.inputPerMillionCents)}</td>
                      <td className={styles.num}>{perMillion(p.outputPerMillionCents)}</td>
                      <td className={styles.num}>{perMillion(p.cachedInputPerMillionCents)}</td>
                      <td className={styles.figure}>{dateName(p.effectiveFrom)}</td>
                      <td style={{ width: 40 }}>
                        <IconButton
                          label={p.effectiveFrom <= "2000-01-01" ? `Delete the ${p.model} price` : `Delete the ${p.model} price from ${dateName(p.effectiveFrom)}`}
                          icon={<IconDelete />}
                          size="sm"
                          disabled={pending}
                          onClick={() => run(() => deleteModelPrice(slug, p.id), { success: "Price deleted.", onOk: () => router.refresh() })}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className={manage.note}>No prices yet.</p>
          )}
          <div>
            <Button size="sm" onClick={() => run(() => addAssistantModelPrices(slug), { onOk: () => router.refresh(), success: "The assistant's models were added." })} disabled={pending}>
              Add the assistant&apos;s models
            </Button>
          </div>
          <div className={styles.form}>
            <div className={styles.row2}>
              <Field label="Model">
                <Input value={model} onChange={(e) => setModel(e.target.value)} maxLength={200} placeholder="claude-sonnet-5.5" />
              </Field>
              <Field label="Provider">
                <Input value={provider} onChange={(e) => setProvider(e.target.value)} maxLength={100} placeholder="anthropic" />
              </Field>
            </div>
            <div className={styles.row3}>
              <Field label="Input">
                <Input inputMode="decimal" value={inPrice} onChange={(e) => setInPrice(e.target.value)} placeholder="$3.00" />
              </Field>
              <Field label="Output">
                <Input inputMode="decimal" value={outPrice} onChange={(e) => setOutPrice(e.target.value)} placeholder="$15.00" />
              </Field>
              <Field label="Cached input">
                <Input inputMode="decimal" value={cachedPrice} onChange={(e) => setCachedPrice(e.target.value)} placeholder="$0.30" />
              </Field>
            </div>
            <div className={styles.inlineForm}>
              <Field label="From">
                <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              </Field>
              <Button variant="primary" onClick={addPrice} loading={pending} disabled={!model.trim()}>
                Add price
              </Button>
            </div>
            <FormError error={error} />
          </div>
        </Section>

        <Section
          title="Billable amount"
          note="On a billable task, the billable amount of AI usage is its cost plus this markup. Leave it empty to bill no AI usage."
        >
          <div className={styles.inlineForm}>
            <Field label="Markup" hint="Percent over cost, such as 20.">
              <Input inputMode="decimal" value={markup} onChange={(e) => setMarkup(e.target.value)} placeholder="Not billed" />
            </Field>
            <Button onClick={saveMarkup} loading={pending}>
              Save markup
            </Button>
          </div>
          <FormError error={markupError} />
        </Section>

        {canSetAssistant ? (
          <Section
            title="The assistant's usage"
            note="Off by default. When set, each request to the assistant also adds an AI usage entry on this internal project, never on the project the person was looking at."
          >
            <div className={styles.row2}>
              <Field label="Record the assistant's usage on">
                <Select
                  value={targetProject}
                  onChange={(e) => {
                    setTargetProject(e.target.value);
                    setTargetTask(internal.find((p) => p.id === e.target.value)?.tasks[0]?.id ?? "");
                  }}
                  options={[{ value: "", label: "Nothing (off)" }, ...internal.map((p) => ({ value: p.id, label: p.name }))]}
                />
              </Field>
              <Field label="Task">
                <Select
                  value={targetTask}
                  onChange={(e) => setTargetTask(e.target.value)}
                  options={targetTasks.map((t) => ({ value: t.id, label: t.name }))}
                  disabled={!targetProject}
                  placeholder="Task"
                />
              </Field>
            </div>
            {internal.length === 0 ? <p className={manage.note}>The workspace has no internal project yet.</p> : null}
            <div>
              <Button onClick={saveTarget} loading={pending} disabled={Boolean(targetProject) && !targetTask}>
                Save
              </Button>
            </div>
          </Section>
        ) : null}
      </div>
    </div>
  );
}
