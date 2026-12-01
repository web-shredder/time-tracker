"use client";

import { useState } from "react";
import { addFederalHolidays, addHoliday, removeHoliday, type HolidayRow } from "@/server/holidays";
import { Button } from "@/ui/Button";
import { Field, Input } from "@/ui/Field";
import { IconButton } from "@/ui/IconButton";
import { IconClose } from "@/ui/icons";
import { Select } from "@/ui/Select";
import { useToast } from "@/ui/Toast";
import { FormError, useRun } from "../_manage/shared";
import styles from "../_manage/manage.module.css";
import own from "./holidays.module.css";

/** "Thursday, November 26" */
function dayLabel(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" });
}

/** The workspace's holidays for one year at a time, with add, remove and the federal list. */
export function Holidays({
  slug,
  canEdit,
  holidays,
  thisYear,
}: {
  slug: string;
  canEdit: boolean;
  holidays: HolidayRow[];
  thisYear: number;
}) {
  const { run, pending } = useRun();
  const toast = useToast();
  const [year, setYear] = useState(thisYear);
  const [date, setDate] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const shown = holidays.filter((h) => h.date.startsWith(`${year}-`));
  const years = [thisYear - 1, thisYear, thisYear + 1, thisYear + 2];

  return (
    <div className={styles.stack}>
      <div className={own.yearRow}>
        <Select
          size="sm"
          className={own.year}
          aria-label="Year"
          value={String(year)}
          options={years.map((y) => ({ value: String(y), label: String(y) }))}
          onChange={(e) => setYear(Number(e.target.value))}
        />
        {canEdit ? (
          <Button
            size="sm"
            variant="secondary"
            loading={pending}
            onClick={() => {
              setError(null);
              run(() => addFederalHolidays(slug, year), {
                onOk: (r) =>
                  toast.show({
                    message: r.added
                      ? `Added ${r.added} federal ${r.added === 1 ? "holiday" : "holidays"} for ${year}.`
                      : `The ${year} federal holidays are already listed.`,
                  }),
                onError: setError,
              });
            }}
          >
            Add {year} United States federal holidays
          </Button>
        ) : null}
      </div>
      {shown.length ? (
        <ul className={styles.list}>
          {shown.map((h) => (
            <li key={h.date} className={styles.listRow}>
              <span className={`${styles.listMain} ${own.holiday}`}>
                <span className={own.date}>{dayLabel(h.date)}</span>
                <span className={own.name}>{h.name}</span>
              </span>
              {canEdit ? (
                <IconButton
                  size="sm"
                  label={`Remove ${h.name}`}
                  icon={<IconClose size={16} />}
                  disabled={pending}
                  onClick={() => {
                    setError(null);
                    run(() => removeHoliday(slug, h.date), { success: `Removed ${h.name}.`, onError: setError });
                  }}
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.note}>No holidays in {year}.</p>
      )}
      {canEdit ? (
        <form
          className={own.addRow}
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            run(() => addHoliday(slug, date, name), {
              success: `Added ${name.trim() || "the holiday"}.`,
              onError: setError,
              onOk: () => {
                setDate("");
                setName("");
              },
            });
          }}
        >
          <Field label="Date">
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Name">
            <Input value={name} placeholder="Day after Thanksgiving" maxLength={120} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Button type="submit" variant="secondary" disabled={pending}>
            Add holiday
          </Button>
        </form>
      ) : null}
      <FormError error={error} />
    </div>
  );
}
