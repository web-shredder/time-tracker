"use client";

// New project, start to finish, in one scrollable dialog: the client (an existing one, or a new
// one created on save), the name and type, the retainer terms or the budget and dates, the
// project rate, the people, the task list and an optional contract. Saving calls
// createProjectWithClient, which writes everything in one database transaction.

import { useMemo, useRef, useState, type ReactNode } from "react";
import { formatHours } from "@/domain/money";
import { linkAsanaProjects } from "@/server/asana/actions";
import { AsanaMark } from "@/ui/AsanaMark";
import { NewProjectAsana } from "./NewProjectAsana";
import { createProjectWithClient, type OneStepProjectInput, type ProjectDialogData, type ProjectType } from "@/server/projects";
import { Avatar } from "@/ui/Avatar";
import { Button } from "@/ui/Button";
import { Combobox, type ComboboxOption } from "@/ui/Combobox";
import { Dialog } from "@/ui/Dialog";
import { Field, Input } from "@/ui/Field";
import { IconButton } from "@/ui/IconButton";
import { IconGroups, IconAddContract, IconChevronDown, IconClose } from "@/ui/icons";
import { InlineChecks } from "../_groups/Checklist";
import { Logo } from "@/ui/Logo";
import { Select } from "@/ui/Select";
import { Switch } from "@/ui/Switch";
import { TYPE_LABELS } from "../_manage/shared";
import type { CreatedProject, ProjectDialogOptions } from "./CreateProvider";
import styles from "./create.module.css";

const TYPES: ProjectType[] = ["retainer", "fixed_fee", "hourly", "internal", "time_off"];
const ROLLOVER = [
  { value: "0", label: "None" },
  { value: "1", label: "1 month" },
  { value: "2", label: "2 months" },
  { value: "3", label: "3 months" },
];
const RENEWALS = [
  { value: "manual", label: "Renewed by agreement" },
  { value: "auto", label: "Renews automatically" },
  { value: "none", label: "Does not renew" },
];

function thisMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

const kindOf = (type: ProjectType) => (type === "internal" ? "internal" : type === "time_off" ? "time_off" : "client");

type ClientChoice = { kind: "existing"; id: string } | { kind: "new"; name: string; website: string } | null;

export function NewProjectDialog({
  slug,
  data,
  loadError,
  options,
  onClose,
  onCreated,
}: {
  slug: string;
  data: ProjectDialogData | null;
  loadError: string | null;
  options: ProjectDialogOptions;
  onClose: () => void;
  onCreated: (project: CreatedProject) => void;
}) {
  const [client, setClient] = useState<ClientChoice>(
    options.clientId ? { kind: "existing", id: options.clientId } : options.newClientName ? { kind: "new", name: options.newClientName, website: "" } : null,
  );
  const [name, setName] = useState(options.name ?? "");
  const [type, setType] = useState<ProjectType>("retainer");
  const [monthlyHours, setMonthlyHours] = useState("");
  const [monthlyFee, setMonthlyFee] = useState("");
  const [startMonth, setStartMonth] = useState(thisMonth());
  const [rollover, setRollover] = useState("0");
  const [budgetKind, setBudgetKind] = useState<"none" | "hours" | "dollars">("none");
  const [budget, setBudget] = useState("");
  const [startsOn, setStartsOn] = useState("");
  const [endsOn, setEndsOn] = useState("");
  const [rate, setRate] = useState("");
  const [people, setPeople] = useState<{ memberId: string; isManager: boolean }[] | null>(null);
  const [customTasks, setCustomTasks] = useState<Set<string> | null>(null);
  const [contractOpen, setContractOpen] = useState(false);
  const [contract, setContract] = useState({ endsOn: "", renewal: "manual" as "manual" | "auto" | "none", term: "12", notice: "30" });
  const [openToAll, setOpenToAll] = useState(false);
  const [groupsOpen, setGroupsOpen] = useState(false);
  const [teamIds, setTeamIds] = useState<string[]>([]);
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [asanaOpen, setAsanaOpen] = useState(false);
  const [asanaGids, setAsanaGids] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const newNameRef = useRef<HTMLInputElement>(null);

  // The creator is on the project's people until they remove themselves.
  const shownPeople = people ?? (data ? [{ memberId: data.me, isManager: false }] : []);
  const kind = kindOf(type);
  const billable = kind === "client";
  const standard = data?.standard[kind] ?? [];
  const kindTasks = useMemo(() => (data?.tasks ?? []).filter((t) => t.kind === kind), [data, kind]);
  const chosenTasks = customTasks ?? new Set(standard);

  const existing = client?.kind === "existing" ? data?.clients.find((c) => c.id === client.id) ?? null : null;

  const clientOptions: ComboboxOption[] = (data?.clients ?? []).map((c) => ({
    value: c.id,
    label: c.name,
    leading: <Logo name={c.name} src={c.logoUrl} size={16} />,
  }));
  const personOptions: ComboboxOption[] = (data?.people ?? [])
    .filter((p) => !shownPeople.some((x) => x.memberId === p.id))
    .map((p) => ({ value: p.id, label: p.name, leading: <Avatar name={p.name} src={p.avatarUrl} size={20} /> }));

  function chooseType(next: ProjectType) {
    setType(next);
    setCustomTasks(null);
    if (kindOf(next) !== "client") setContractOpen(false);
  }

  async function save() {
    setError(null);
    if (!client) return setError("Choose a client, or create one.");
    const input: OneStepProjectInput = {
      client: client.kind === "existing" ? { id: client.id } : { name: client.name, website: client.website },
      name: name.trim() || TYPE_LABELS[type],
      type,
      openToAll,
      people: shownPeople,
      ...(type === "retainer" ? { terms: { startMonth, monthlyHours, monthlyFee, rolloverMonths: Number(rollover) } } : {}),
      ...(type === "fixed_fee" || type === "hourly" ? { budgetKind, budget, startsOn, endsOn } : {}),
      ...((type === "fixed_fee" || type === "hourly") && rate.trim() ? { projectRate: rate } : {}),
      ...(customTasks ? { tasks: kindTasks.filter((t) => customTasks.has(t.id)).map((t) => ({ taskId: t.id, billable: billable ? t.billable : false })) } : {}),
      ...(teamIds.length ? { teamIds } : {}),
      ...(groupIds.length ? { groupIds } : {}),
      ...(billable && contractOpen
        ? { contract: { endsOn: contract.endsOn, renewal: contract.renewal, renewalTermMonths: contract.term, noticeDays: contract.notice } }
        : {}),
    };
    setPending(true);
    let r: Awaited<ReturnType<typeof createProjectWithClient>>;
    try {
      r = await createProjectWithClient(slug, input);
    } catch {
      r = { ok: false, error: "Could not reach the server. Try again." };
    }
    // Asana links are written after the project exists; a failed link leaves the project as created.
    if (r.ok && asanaGids.length) await linkAsanaProjects(slug, r.id, asanaGids).catch(() => null);
    setPending(false);
    if (!r.ok) return setError(r.error);
    onCreated({
      id: r.id,
      name: input.name,
      clientId: r.clientId,
      clientName: r.clientName,
      clientLogoUrl: existing?.logoUrl ?? null,
    });
  }

  const tasksLine = `${chosenTasks.size} ${customTasks ? "" : "standard "}${chosenTasks.size === 1 ? "task" : "tasks"}`;

  return (
    <Dialog
      open
      onClose={onClose}
      title="New project"
      width="lg"
      scroll
      footer={
        <div className={styles.footer}>
          {error ? (
            <p className={styles.error} role="alert">
              {error}
            </p>
          ) : (
            <span />
          )}
          <div className={styles.footerButtons}>
            <Button variant="quiet" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" form="new-project-form" loading={pending} disabled={!data}>
              Create project
            </Button>
          </div>
        </div>
      }
    >
      <form
        id="new-project-form"
        className={styles.form}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {loadError ? <p className={styles.error}>{loadError}</p> : null}

        {client?.kind === "new" ? (
          <div className={styles.newClient}>
            <div className={styles.row2}>
              <Field label="New client">
                <Input
                  ref={newNameRef}
                  value={client.name}
                  autoComplete="off"
                  data-autofocus={client.name ? undefined : ""}
                  onChange={(e) => setClient({ ...client, name: e.target.value })}
                />
              </Field>
              <Field label="Website" hint="Optional. Its icon becomes the logo.">
                <Input
                  value={client.website}
                  placeholder="example.com"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => setClient({ ...client, website: e.target.value })}
                />
              </Field>
            </div>
            <button type="button" className={styles.textButton} onClick={() => setClient(null)}>
              Choose an existing client
            </button>
          </div>
        ) : (
          <Field label="Client">
            <Combobox
              options={clientOptions}
              value={client?.kind === "existing" ? client.id : null}
              placeholder={data ? "Search clients" : "Loading clients"}
              emptyText="No client has this name"
              onChange={(id) => setClient({ kind: "existing", id })}
              action={{
                label: (q) => (q ? `Create client "${q}"` : "Create client"),
                onSelect: (q) => {
                  setClient({ kind: "new", name: q, website: "" });
                  if (!q) setTimeout(() => newNameRef.current?.focus(), 0);
                },
              }}
            />
          </Field>
        )}

        <div className={styles.row2}>
          <Field label="Project name" hint={name.trim() ? undefined : `Left empty, the name is "${TYPE_LABELS[type]}".`}>
            <Input
              value={name}
              placeholder={TYPE_LABELS[type]}
              autoComplete="off"
              data-autofocus={client && client.kind === "existing" ? "" : undefined}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <div className={styles.typeField}>
            <span className={styles.label} id="new-project-type">
              Type
            </span>
            <div role="radiogroup" aria-labelledby="new-project-type" className={styles.segments}>
              {TYPES.map((t) => (
                <button
                  key={t}
                  type="button"
                  role="radio"
                  aria-checked={type === t}
                  className={styles.segment}
                  onClick={() => chooseType(t)}
                  onKeyDown={(e) => {
                    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
                    e.preventDefault();
                    const i = (TYPES.indexOf(t) + (e.key === "ArrowRight" ? 1 : -1) + TYPES.length) % TYPES.length;
                    chooseType(TYPES[i]);
                    (e.currentTarget.parentElement?.children[i] as HTMLElement | undefined)?.focus();
                  }}
                  tabIndex={type === t ? 0 : -1}
                >
                  {TYPE_LABELS[t]}
                </button>
              ))}
            </div>
          </div>
        </div>

        {type === "retainer" ? (
          <Section title="Terms">
            <div className={styles.row4}>
              <Field label="Monthly hours">
                <Input value={monthlyHours} onChange={(e) => setMonthlyHours(e.target.value)} inputMode="decimal" placeholder="20" />
              </Field>
              <Field label="Monthly fee">
                <Input value={monthlyFee} onChange={(e) => setMonthlyFee(e.target.value)} inputMode="decimal" placeholder="$4,000" />
              </Field>
              <Field label="Start month">
                <Input type="month" value={startMonth} onChange={(e) => setStartMonth(e.target.value)} />
              </Field>
              <Field label="Rollover">
                <Select value={rollover} onChange={(e) => setRollover(e.target.value)} options={ROLLOVER} />
              </Field>
            </div>
            {monthlyHours && monthlyFee ? <FeePerHour hours={monthlyHours} fee={monthlyFee} /> : null}
          </Section>
        ) : null}

        {type === "fixed_fee" || type === "hourly" ? (
          <Section title="Budget, dates and rate">
            <div className={styles.row4}>
              <Field label="Budget">
                <Select
                  value={budgetKind}
                  onChange={(e) => setBudgetKind(e.target.value as typeof budgetKind)}
                  options={[
                    { value: "none", label: "No budget" },
                    { value: "hours", label: "Hours" },
                    { value: "dollars", label: "Dollars" },
                  ]}
                />
              </Field>
              <Field label={budgetKind === "dollars" ? "Total dollars" : "Total hours"}>
                <Input
                  value={budgetKind === "none" ? "" : budget}
                  onChange={(e) => setBudget(e.target.value)}
                  disabled={budgetKind === "none"}
                  inputMode="decimal"
                  placeholder={budgetKind === "dollars" ? "$12,000" : budgetKind === "hours" ? "120" : ""}
                />
              </Field>
              <Field label="Start date">
                <Input type="date" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} />
              </Field>
              <Field label="End date">
                <Input type="date" value={endsOn} onChange={(e) => setEndsOn(e.target.value)} />
              </Field>
            </div>
            <div className={styles.row2}>
              <Field label="Project rate" hint="Optional. Replaces each person's billable rate here.">
                <Input value={rate} onChange={(e) => setRate(e.target.value)} inputMode="decimal" placeholder="$150 an hour" />
              </Field>
            </div>
          </Section>
        ) : null}


        <Section title="People" aside={<span className={styles.faint}>{shownPeople.length}</span>}>
          <ul className={styles.people}>
            {shownPeople.map((p) => {
              const person = data?.people.find((x) => x.id === p.memberId);
              const label = person?.name ?? "Person";
              return (
                <li key={p.memberId} className={styles.person}>
                  <Avatar name={label} src={person?.avatarUrl} size={20} />
                  <span className={styles.personName}>
                    {label}
                    {p.memberId === data?.me ? <span className={styles.faint}> (you)</span> : null}
                  </span>
                  {data?.canSetManager ? (
                    <Switch
                      checked={p.isManager}
                      text="Manager"
                      label={`${label} manages this project`}
                      onChange={(v) => setPeople(shownPeople.map((x) => (x.memberId === p.memberId ? { ...x, isManager: v } : x)))}
                    />
                  ) : null}
                  <IconButton
                    size="sm"
                    label={`Remove ${label}`}
                    icon={<IconClose size={14} />}
                    onClick={() => setPeople(shownPeople.filter((x) => x.memberId !== p.memberId))}
                  />
                </li>
              );
            })}
          </ul>
          <div className={styles.addPerson}>
            <Combobox
              aria-label="Add person"
              options={personOptions}
              value={null}
              placeholder="Add person"
              emptyText="Everyone is on the project"
              onChange={(id) => setPeople([...shownPeople, { memberId: id, isManager: false }])}
            />
          </div>
          <label className={styles.check}>
            <input type="checkbox" checked={openToAll} onChange={(e) => setOpenToAll(e.target.checked)} />
            <span>Open to the whole workspace</span>
          </label>
        </Section>

        {(data?.teams.length ?? 0) + (data?.groups.length ?? 0) > 0 ? (
          groupsOpen ? (
            <Section
              title="Teams and groups"
              aside={
                <button
                  type="button"
                  className={styles.textButton}
                  onClick={() => {
                    setGroupsOpen(false);
                    setTeamIds([]);
                    setGroupIds([]);
                  }}
                >
                  Remove
                </button>
              }
            >
              {data?.teams.length ? (
                <Field label="Teams" hint="Each team's people can log time here, and people added to the team later too.">
                  <InlineChecks
                    label="Teams"
                    items={data.teams.map((t) => ({ id: t.id, label: t.name, color: t.color, meta: (t.memberIds?.length ?? 0) === 1 ? "1 person" : `${t.memberIds?.length ?? 0} people` }))}
                    chosen={teamIds}
                    onChange={setTeamIds}
                  />
                </Field>
              ) : null}
              {data?.groups.length ? (
                <Field label="Project groups">
                  <InlineChecks label="Project groups" items={data.groups.map((g) => ({ id: g.id, label: g.name, color: g.color }))} chosen={groupIds} onChange={setGroupIds} />
                </Field>
              ) : null}
            </Section>
          ) : (
            <button type="button" className={styles.disclosure} aria-expanded={false} onClick={() => setGroupsOpen(true)}>
              <IconGroups size={16} />
              Teams and groups
              <IconChevronDown size={14} className={styles.disclosureChevron} />
            </button>
          )
        ) : null}

        {data?.canSetManager ? (
          asanaOpen ? (
            <Section
              title="Asana"
              aside={
                <button type="button" className={styles.textButton} onClick={() => (setAsanaOpen(false), setAsanaGids([]))}>
                  Remove
                </button>
              }
            >
              <NewProjectAsana slug={slug} chosen={asanaGids} onChange={setAsanaGids} />
            </Section>
          ) : (
            <button type="button" className={styles.disclosure} aria-expanded={false} onClick={() => setAsanaOpen(true)}>
              <AsanaMark size={16} />
              Asana
              <IconChevronDown size={14} className={styles.disclosureChevron} />
            </button>
          )
        ) : null}

        <Section
          title="Tasks"
          aside={
            <button
              type="button"
              className={styles.textButton}
              aria-expanded={customTasks !== null}
              onClick={() => setCustomTasks(customTasks ? null : new Set(standard))}
            >
              {customTasks ? "Use the standard list" : "Customize"}
            </button>
          }
        >
          <p className={styles.line}>{tasksLine}</p>
          {customTasks ? (
            <TaskChecklist
              tasks={kindTasks}
              chosen={customTasks}
              onToggle={(id, on) => {
                const next = new Set(customTasks);
                if (on) next.add(id);
                else next.delete(id);
                setCustomTasks(next);
              }}
            />
          ) : null}
        </Section>

        {billable ? (
          contractOpen ? (
            <Section
              title="Contract"
              aside={
                <button type="button" className={styles.textButton} onClick={() => setContractOpen(false)}>
                  Remove contract
                </button>
              }
            >
              <div className={styles.row4}>
                <Field label="End date">
                  <Input type="date" value={contract.endsOn} onChange={(e) => setContract({ ...contract, endsOn: e.target.value })} />
                </Field>
                <Field label="Renewal">
                  <Select value={contract.renewal} onChange={(e) => setContract({ ...contract, renewal: e.target.value as typeof contract.renewal })} options={RENEWALS} />
                </Field>
                {contract.renewal === "auto" ? (
                  <Field label="Term in months">
                    <Input value={contract.term} inputMode="numeric" onChange={(e) => setContract({ ...contract, term: e.target.value })} />
                  </Field>
                ) : (
                  <span />
                )}
                <Field label="Notice in days">
                  <Input value={contract.notice} inputMode="numeric" onChange={(e) => setContract({ ...contract, notice: e.target.value })} />
                </Field>
              </div>
              <p className={styles.hint}>The contract starts with the project{type === "retainer" ? "'s start month" : startsOn ? "'s start date" : " today"}.</p>
            </Section>
          ) : (
            <button type="button" className={styles.disclosure} onClick={() => setContractOpen(true)}>
              <IconAddContract size={16} />
              Add contract
              <IconChevronDown size={14} className={styles.disclosureChevron} />
            </button>
          )
        ) : null}
      </form>
    </Dialog>
  );
}

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className={styles.section} aria-label={title}>
      <header className={styles.sectionHead}>
        <h3 className={styles.sectionTitle}>{title}</h3>
        {aside}
      </header>
      {children}
    </section>
  );
}

function FeePerHour({ hours, fee }: { hours: string; fee: string }) {
  const h = Number(hours.replace(/[^0-9.]/g, ""));
  const f = Number(fee.replace(/[^0-9.]/g, ""));
  if (!(h > 0) || !(f > 0)) return null;
  return (
    <p className={styles.hint}>
      {`$${(f / h).toLocaleString("en-US", { maximumFractionDigits: 2 })} an hour at ${formatHours(Math.round(h * 60))} hours.`}
    </p>
  );
}

function TaskChecklist({
  tasks,
  chosen,
  onToggle,
}: {
  tasks: ProjectDialogData["tasks"];
  chosen: Set<string>;
  onToggle: (id: string, on: boolean) => void;
}) {
  const groups = new Map<string, ProjectDialogData["tasks"]>();
  for (const t of tasks) {
    const g = t.group ?? "Other";
    groups.set(g, [...(groups.get(g) ?? []), t]);
  }
  return (
    <div className={styles.taskGroups}>
      {[...groups.entries()].map(([group, list]) => (
        <fieldset key={group} className={styles.taskGroup}>
          <legend className={styles.taskGroupName}>{group}</legend>
          {list.map((t) => (
            <label key={t.id} className={styles.check}>
              <input type="checkbox" checked={chosen.has(t.id)} onChange={(e) => onToggle(t.id, e.target.checked)} />
              <span>{t.name}</span>
            </label>
          ))}
        </fieldset>
      ))}
    </div>
  );
}
