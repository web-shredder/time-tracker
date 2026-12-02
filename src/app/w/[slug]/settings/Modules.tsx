"use client";

import Link from "next/link";
import { useState } from "react";
import { MODULES, type ModuleKey, type Modules as ModuleState } from "@/domain/modules";
import { setWorkspaceModules } from "@/server/invoicing/actions";
import { Switch } from "@/ui/Switch";
import { IconExpenses, IconInvoices } from "@/ui/icons";
import { useToast } from "@/ui/Toast";
import { useRun } from "../_manage/shared";
import manageStyles from "../_manage/manage.module.css";
import styles from "./modules.module.css";

/** One switch per optional module, with a sentence each. Owners and admins change them. */
export function ModulesSection({ slug, canEdit, modules }: { slug: string; canEdit: boolean; modules: ModuleState }) {
  const [state, setState] = useState(modules);
  const { run } = useRun();
  const toast = useToast();
  function toggle(key: ModuleKey, on: boolean) {
    const before = state;
    run(() => setWorkspaceModules(slug, { [key]: on }), {
      optimistic: () => setState({ ...state, [key]: on }),
      onOk: () => toast.show({ message: `${MODULES.find((m) => m.key === key)?.label} ${on ? "on" : "off"}.` }),
      onError: (error) => {
        setState(before);
        toast.show({ message: error, tone: "error" });
      },
    });
  }
  return (
    <div className={styles.list}>
      {MODULES.map((m) => (
        <div key={m.key} className={styles.row}>
          <div className={styles.text}>
            <p className={styles.name}>{m.label}</p>
            <p className={styles.sentence}>{state[m.key] && m.offText ? `${m.text} ${m.offText}` : m.text}</p>
          </div>
          <Switch
            checked={state[m.key]}
            onChange={(on) => toggle(m.key, on)}
            label={m.label}
            disabled={!canEdit}
          />
        </div>
      ))}
      {canEdit && (state.invoices || state.estimates || state.expenses) ? (
        <div className={styles.links}>
          {state.invoices || state.estimates ? (
            <Link href={`/w/${slug}/settings/billing`} className={manageStyles.actionLink}>
              <IconInvoices size={16} />
              Invoice and estimate settings
            </Link>
          ) : null}
          {state.expenses ? (
            <Link href={`/w/${slug}/settings/billing#expense-categories`} className={manageStyles.actionLink}>
              <IconExpenses size={16} />
              Expense categories
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
