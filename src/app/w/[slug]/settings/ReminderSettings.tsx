"use client";

import { useState } from "react";
import { saveReminderSettings } from "@/server/reminders/actions";
import { Button } from "@/ui/Button";
import { Field, Input } from "@/ui/Field";
import { Select } from "@/ui/Select";
import { Switch } from "@/ui/Switch";
import { FormError, useRun } from "../_manage/shared";
import styles from "../_manage/manage.module.css";

export type ReminderSettingsValue = { enabled: boolean; weekday: number; hour: number; thresholdPercent: number };

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const hourLabel = (h: number) => `${h % 12 === 0 ? 12 : h % 12}:00 ${h < 12 ? "AM" : "PM"}`;

/** Settings > Timesheet reminder: on or off, the day and hour in the workspace's time zone, and the threshold. */
export function ReminderSettings({ slug, canEdit, value, emailOn, timezone }: { slug: string; canEdit: boolean; value: ReminderSettingsValue; emailOn: boolean; timezone: string }) {
  const { run, pending } = useRun();
  const [s, setS] = useState({ ...value, threshold: String(value.thresholdPercent) });
  const [error, setError] = useState<string | null>(null);
  const off = !canEdit || pending;
  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        run(() => saveReminderSettings(slug, { enabled: s.enabled, weekday: s.weekday, hour: s.hour, thresholdPercent: s.threshold }), {
          success: "Reminder settings saved.",
          onError: setError,
        });
      }}
    >
      <Switch label="Send timesheet reminders" text="Send timesheet reminders" checked={s.enabled} disabled={off} onChange={(on) => setS({ ...s, enabled: on })} />
      <div className={styles.formRow}>
        <Field label="Day">
          <Select value={String(s.weekday)} disabled={off || !s.enabled} onChange={(e) => setS({ ...s, weekday: Number(e.target.value) })} options={DAYS.map((d, i) => ({ value: String(i), label: d }))} />
        </Field>
        <Field label="Time" hint={timezone}>
          <Select
            value={String(s.hour)}
            disabled={off || !s.enabled}
            onChange={(e) => setS({ ...s, hour: Number(e.target.value) })}
            options={Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: hourLabel(h) }))}
          />
        </Field>
        <Field label="Remind when short by more than" hint="Percent of the week's capacity">
          <Input value={s.threshold} inputMode="numeric" disabled={off || !s.enabled} onChange={(e) => setS({ ...s, threshold: e.target.value })} />
        </Field>
      </div>
      <p className={styles.note}>
        {emailOn
          ? "Each person who tracks time gets one email for the week when their logged hours are short of their capacity, less holidays and time off. Each person can turn their reminder off in the account menu."
          : "Email delivery is not set up, so no reminder is sent."}
      </p>
      <FormError error={error} />
      {canEdit ? (
        <div>
          <Button type="submit" loading={pending}>
            Save reminders
          </Button>
        </div>
      ) : null}
    </form>
  );
}
