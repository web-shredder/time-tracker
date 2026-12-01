"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  deleteCalendarRule,
  disconnectCalendar,
  getCalendarSettings,
  restoreCalendarRule,
  setCalendarPrefs,
  setCalendarSelection,
  updateCalendarRule,
} from "@/server/calendar/actions";
import type { CalendarSettings, RuleRow } from "@/server/calendar/types";
import type { CalendarPrefs } from "@/domain/gcal/suggest";
import type { Labels, PickerProject } from "@/server/time-types";
import { Button, buttonClass } from "@/ui/Button";
import { Combobox } from "@/ui/Combobox";
import { Dialog } from "@/ui/Dialog";
import { Field } from "@/ui/Field";
import { IconButton } from "@/ui/IconButton";
import { IconDelete, IconEdit } from "@/ui/icons";
import { Logo } from "@/ui/Logo";
import { Switch } from "@/ui/Switch";
import { useToast } from "@/ui/Toast";
import { Check, FormError, formatDate, useRun } from "../_manage/shared";
import styles from "../_manage/manage.module.css";
import { GoogleMark } from "../time/calendar/GoogleMark";
import { projectOptions } from "../time/projectOptions";
import { TaskPicker, taskForProject } from "../time/TaskPicker";
import own from "./calendar-settings.module.css";

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className={styles.section}>
      <div className={styles.sectionHead}>
        <h2 className={styles.sectionTitle}>{title}</h2>
        {note ? <p className={styles.note}>{note}</p> : null}
      </div>
      <div className={styles.sectionBody}>{children}</div>
    </section>
  );
}

const startUrl = (slug: string, calendars = false) => `/api/google/calendar/start?w=${encodeURIComponent(slug)}${calendars ? "&calendars=1" : ""}`;

export function CalendarSettingsScreen({ slug, initial, projects, labels }: { slug: string; initial: CalendarSettings; projects: PickerProject[]; labels: Labels }) {
  const [settings, setSettings] = useState(initial);
  const toast = useToast();
  const router = useRouter();
  const { run, pending } = useRun();
  const [confirm, setConfirm] = useState(false);
  const [editing, setEditing] = useState<RuleRow | null>(null);

  async function reload() {
    const r = await getCalendarSettings(slug);
    if (r.ok) setSettings(r.settings);
  }

  // Back from Google's consent screen with ?calendar=...
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get("calendar");
    if (!result) return;
    window.history.replaceState(window.history.state, "", window.location.pathname);
    const messages: Record<string, string> = {
      connected: "Google Calendar connected.",
      denied: "Google Calendar was not changed.",
      scope: "Google Calendar was not connected: allow reading calendar events on Google's screen.",
      failed: "Google Calendar could not be connected. Try again.",
    };
    if (messages[result]) toast.show({ message: messages[result], tone: result === "connected" || result === "denied" ? undefined : "error" });
  }, [toast]);

  const connected = settings.status === "connected";
  const assignments = settings.rules.filter((r) => !r.hidden);
  const hidden = settings.rules.filter((r) => r.hidden);

  function setPref(patch: Partial<CalendarPrefs>) {
    const before = settings.prefs;
    setSettings((s) => ({ ...s, prefs: { ...s.prefs, ...patch } }));
    run(() => setCalendarPrefs(slug, patch), { onError: (e) => (setSettings((s) => ({ ...s, prefs: before })), toast.show({ message: e, tone: "error" })) });
  }

  function toggleCalendar(id: string, on: boolean) {
    const cals = settings.calendars ?? [];
    const next = cals.filter((c) => (c.id === id ? on : c.selected)).map((c) => (c.primary ? "primary" : c.id));
    if (next.length === 0) {
      toast.show({ message: "Choose at least one calendar.", tone: "error" });
      return;
    }
    setSettings((s) => ({ ...s, selected: next, calendars: cals.map((c) => (c.id === id ? { ...c, selected: on } : c)) }));
    run(() => setCalendarSelection(slug, next), { onError: (e) => (void reload(), toast.show({ message: e, tone: "error" })) });
  }

  return (
    <div className={styles.page}>
      <div className={styles.head}>
        <div className={styles.titleBlock}>
          <h1 className={styles.title}>Google Calendar</h1>
          <p className={styles.subtitle}>Your calendar events appear on your Time screen as suggestions. Only you see them.</p>
        </div>
      </div>
      <div className={styles.sections}>
        <Section title="Connection">
          {settings.status === "disconnected" ? (
            <div className={own.row}>
              <p className={styles.muted}>Not connected.</p>
              <a href={startUrl(slug)} className={buttonClass("secondary", "md")}>
                <GoogleMark size={16} />
                <span>Connect Google Calendar</span>
              </a>
            </div>
          ) : (
            <div className={own.row}>
              <div className={own.account}>
                <GoogleMark size={20} />
                <div>
                  <p className={own.strong}>{settings.email ?? "Google account"}</p>
                  <p className={styles.faint}>
                    {settings.status === "reconnect"
                      ? "Google stopped sharing your events with this app. Reconnect to see them."
                      : `Connected ${settings.connectedAt ? formatDate(settings.connectedAt.slice(0, 10)) : ""}. Read-only access to your calendar events.`}
                  </p>
                </div>
              </div>
              <div className={own.actions}>
                {settings.status === "reconnect" ? (
                  <a href={startUrl(slug)} className={buttonClass("secondary", "md")}>
                    Reconnect
                  </a>
                ) : null}
                <Button variant="dangerQuiet" onClick={() => setConfirm(true)}>
                  Disconnect
                </Button>
              </div>
            </div>
          )}
        </Section>

        {settings.status !== "disconnected" ? (
          <Section title="Calendars" note="The calendars whose events are suggested.">
            {settings.calendars ? (
              <div className={styles.stack}>
                {settings.calendars.map((c) => (
                  <Check key={c.id} label={c.primary ? `${c.name} (primary)` : c.name} checked={c.selected} disabled={!connected} onChange={(on) => toggleCalendar(c.id, on)} />
                ))}
              </div>
            ) : (
              <div className={styles.stack}>
                <Check label="Primary calendar" checked disabled onChange={() => {}} />
                <div>
                  <a href={startUrl(slug, true)} className={buttonClass("secondary", "sm")}>
                    Choose other calendars
                  </a>
                  <p className={`${styles.faint} ${own.hint}`}>Google asks once more, to let this app read the list of your calendars.</p>
                </div>
              </div>
            )}
          </Section>
        ) : null}

        <Section title="Suggestions">
          <div className={styles.stack}>
            <div className={own.switchRow}>
              <Switch checked={settings.prefs.titleAsNote} onChange={(v) => setPref({ titleAsNote: v })} label="Use the event title as the note" text="Use the event title as the note" />
            </div>
            <div className={own.switchRow}>
              <Switch checked={settings.prefs.includeAllDay} onChange={(v) => setPref({ includeAllDay: v })} label="Suggest all-day events" text="Suggest all-day events" />
            </div>
            <div className={own.switchRow}>
              <Switch checked={settings.prefs.includeFree} onChange={(v) => setPref({ includeFree: v })} label="Suggest events shown as free" text="Suggest events shown as free" />
            </div>
            <p className={styles.faint}>Declined, cancelled, working location and out of office events are never suggested, nor are events over 8 hours.</p>
          </div>
        </Section>

        <Section title="Remembered assignments" note="Events with these names log to this project and task in one click.">
          {assignments.length === 0 ? (
            <p className={styles.muted}>None yet. Log a calendar event with Remember checked to add one.</p>
          ) : (
            <ul className={styles.list}>
              {assignments.map((r) => {
                const p = r.projectId ? labels.projects[r.projectId] : null;
                return (
                  <li key={r.id} className={`${styles.listRow} ${own.ruleRow}`}>
                    <div className={own.ruleMain}>
                      <p className={own.ruleName} title={r.label}>
                        {r.label}
                        {r.kind === "recurring" ? <span className={styles.faint}> (recurring series)</span> : null}
                      </p>
                      <p className={own.ruleTarget}>
                        <Logo name={p?.clientName || "Project"} src={p?.clientLogoUrl} size={16} />
                        <span>
                          {p?.name ?? "Project"}, {r.taskId ? (labels.tasks[r.taskId] ?? "Task") : "Task"}
                        </span>
                      </p>
                      {r.ignored ? <p className={own.ignored}>This project is archived or no longer open to you, so these events ask again.</p> : null}
                    </div>
                    <span className={`${styles.faint} ${own.uses}`}>{r.uses === 1 ? "Used once" : `Used ${r.uses} times`}</span>
                    <span className={styles.rowActions}>
                      <IconButton size="sm" label={`Edit assignment for ${r.label}`} icon={<IconEdit />} onClick={() => setEditing(r)} />
                      <IconButton
                        size="sm"
                        label={`Delete assignment for ${r.label}`}
                        icon={<IconDelete />}
                        onClick={() =>
                          run(() => deleteCalendarRule(slug, r.id), {
                            success: "Assignment deleted.",
                            optimistic: () => setSettings((s) => ({ ...s, rules: s.rules.filter((x) => x.id !== r.id) })),
                            onError: (e) => (void reload(), toast.show({ message: e, tone: "error" })),
                          })
                        }
                      />
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>

        <Section title="Hidden names" note="Events with these names are never suggested.">
          {hidden.length === 0 ? (
            <p className={styles.muted}>None.</p>
          ) : (
            <ul className={styles.list}>
              {hidden.map((r) => (
                <li key={r.id} className={styles.listRow}>
                  <span className={own.ruleName}>{r.label}</span>
                  <Button
                    size="sm"
                    variant="secondary"
                    aria-label={`Show events named ${r.label}`}
                    onClick={() =>
                      run(() => restoreCalendarRule(slug, r.id), {
                        success: "Events with this name are suggested again.",
                        onOk: () => void reload(),
                      })
                    }
                  >
                    Show again
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>

      <Dialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Disconnect Google Calendar"
        description="The app's access is revoked at Google and your cached events are deleted. Your remembered assignments stay, and entries you logged stay."
        width="sm"
      >
        <div className={styles.footerEnd}>
          <Button variant="secondary" onClick={() => setConfirm(false)}>
            Cancel
          </Button>
          <Button
            variant="danger"
            loading={pending}
            onClick={() =>
              run(() => disconnectCalendar(slug), {
                onOk: (r) => {
                  setConfirm(false);
                  toast.show({ message: r.revoked ? "Google Calendar disconnected." : "Google Calendar disconnected. Google did not confirm the revoke; remove access in your Google Account if it is still listed." });
                  void reload();
                  router.refresh();
                },
              })
            }
          >
            Disconnect Google Calendar
          </Button>
        </div>
      </Dialog>

      {editing ? (
        <EditRule
          rule={editing}
          projects={projects}
          onClose={() => setEditing(null)}
          onSave={(projectId, taskId, done) =>
            run(() => updateCalendarRule(slug, editing.id, projectId, taskId), {
              success: "Assignment saved.",
              onOk: () => {
                setEditing(null);
                void reload();
              },
              onError: done,
            })
          }
        />
      ) : null}
    </div>
  );
}

function EditRule({
  rule,
  projects,
  onClose,
  onSave,
}: {
  rule: RuleRow;
  projects: PickerProject[];
  onClose: () => void;
  onSave: (projectId: string, taskId: string, onError: (e: string) => void) => void;
}) {
  const [projectId, setProjectId] = useState<string | null>(rule.projectId && projects.some((p) => p.id === rule.projectId) ? rule.projectId : null);
  const [taskId, setTaskId] = useState<string | null>(rule.taskId);
  const [error, setError] = useState<string | null>(null);
  const project = projects.find((p) => p.id === projectId) ?? null;
  return (
    <Dialog open onClose={onClose} title="Edit assignment" description={`Events named "${rule.label}"`}>
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          if (!projectId || !taskId || !project?.tasks.some((t) => t.id === taskId)) {
            setError("Choose a project and task.");
            return;
          }
          onSave(projectId, taskId, setError);
        }}
      >
        <Field label="Project">
          <Combobox
            options={projectOptions(projects)}
            value={projectId}
            placeholder="Search projects"
            onChange={(id) => {
              setProjectId(id);
              setTaskId(taskForProject(projects.find((p) => p.id === id), taskId));
            }}
          />
        </Field>
        <Field label="Task">
          <TaskPicker project={project} value={taskId} placeholder="Choose a task" onChange={setTaskId} />
        </Field>
        <FormError error={error} />
        <div className={styles.footerEnd}>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary">
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
