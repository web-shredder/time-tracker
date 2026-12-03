"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/ui/Button";
import { IconButton } from "@/ui/IconButton";
import {
  IconAdd,
  IconArchive,
  IconCopy,
  IconDelete,
  IconDuplicate,
  IconEdit,
  IconNext,
  IconPrevious,
  IconRates,
  IconRestore,
  IconSearch,
} from "@/ui/icons";
import { Square } from "lucide-react";
import { Combobox, type ComboboxOption } from "@/ui/Combobox";
import { Dialog } from "@/ui/Dialog";
import { EmptyState } from "@/ui/EmptyState";
import { Field, Input, Textarea } from "@/ui/Field";
import { Select } from "@/ui/Select";
import { Shell, type ShellRole } from "@/ui/Shell";
import { CellNote, Table, type TableColumn } from "@/ui/Table";
import { Tabs } from "@/ui/Tabs";
import { ToastPreview, ToastProvider, useToast } from "@/ui/Toast";
import { projectColorStyle } from "@/ui/projectColors";
import { MockWeek, formatMinutes } from "./MockWeek";
import styles from "./Gallery.module.css";

const WORKSPACES = [
  { name: "Example Agency", slug: "example-agency" },
  { name: "Northside Studio", slug: "northside" },
];

const PROJECT_OPTIONS: ComboboxOption[] = [
  { value: "p1", label: "Website redesign", group: "Acme Health" },
  { value: "p2", label: "Paid search", group: "Acme Health" },
  { value: "p3", label: "SEO retainer", group: "Northwind" },
  { value: "p4", label: "Monthly reporting", group: "Northwind" },
  { value: "p5", label: "Content", group: "Harbor Dental" },
  { value: "p6", label: "Brand refresh", group: "Copperline" },
  { value: "p7", label: "Internal", group: "Example Agency" },
  { value: "p8", label: "Time off", group: "Example Agency" },
];

type ProjectRow = {
  id: string;
  name: string;
  client: string;
  type: string;
  color: number;
  hours: number;
  budget: number | null;
  fee: number | null;
  archived?: boolean;
};

const PROJECTS: ProjectRow[] = [
  { id: "1", name: "Website redesign", client: "Acme Health", type: "Fixed fee", color: 7, hours: 6930, budget: 12000, fee: 4800000 },
  { id: "2", name: "SEO retainer", client: "Northwind", type: "Retainer", color: 5, hours: 2115, budget: 2400, fee: 600000 },
  { id: "3", name: "Paid search", client: "Larkspur", type: "Hourly", color: 2, hours: 1290, budget: null, fee: null },
  { id: "4", name: "Content", client: "Harbor Dental", type: "Retainer", color: 9, hours: 1860, budget: 1800, fee: 450000 },
  { id: "5", name: "Brand refresh", client: "Copperline", type: "Fixed fee", color: 1, hours: 4410, budget: 6000, fee: 2200000 },
  { id: "6", name: "Internal", client: "Example Agency", type: "Internal", color: 10, hours: 3075, budget: null, fee: null },
  { id: "7", name: "Local listings", client: "Pinecrest", type: "Hourly", color: 4, hours: 480, budget: null, fee: null, archived: true },
];

type PersonRow = { id: string; name: string; email: string; role: string; billable: number; cost: number; capacity: number };

const PEOPLE: PersonRow[] = [
  { id: "a", name: "Alex Rivera", email: "alex@example.com", role: "Owner", billable: 25000, cost: 9500, capacity: 40 },
  { id: "b", name: "Casey Moreno", email: "casey@example.com", role: "Admin", billable: 17500, cost: 6200, capacity: 40 },
  { id: "c", name: "Jordan Lee", email: "jordan@example.com", role: "Manager", billable: 15000, cost: 5400, capacity: 40 },
  { id: "d", name: "Riley Chen", email: "riley@example.com", role: "Member", billable: 12500, cost: 4100, capacity: 32 },
];

const dollars = (cents: number) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

export function Gallery() {
  const [role, setRole] = useState<ShellRole>("owner");
  return (
    <ToastProvider>
      <Shell
        workspace={WORKSPACES[0]}
        workspaces={WORKSPACES}
        user={{ name: "Alex Rivera", email: "alex@example.com" }}
        role={role}
        current="time"
        timer={<MockTimer />}
      >
        <MockWeek />
        <Kit role={role} setRole={setRole} />
      </Shell>
    </ToastProvider>
  );
}

function MockTimer() {
  return (
    <div className={styles.timer}>
      <span className={styles.timerDot} aria-hidden="true" />
      <span className={styles.timerEntry} style={projectColorStyle(7)}>
        <span className={styles.timerProject}>Website redesign</span>
        <span className={styles.timerMeta}>Acme Health, Design</span>
      </span>
      <span className={styles.timerClock}>0:42:10</span>
      <IconButton size="sm" variant="primary" label="Stop timer" icon={<Square size={12} fill="currentColor" aria-hidden="true" />} />
    </div>
  );
}

const SWATCHES: { name: string; token: string }[] = [
  { name: "Paper (page)", token: "--bg" },
  { name: "Surface", token: "--surface" },
  { name: "Sunken", token: "--bg-sunken" },
  { name: "Warm black (primary action)", token: "--bg-inverse" },
  { name: "Neon yellow (highlight)", token: "--highlight" },
  { name: "Lavender (selected field)", token: "--accent-soft" },
  { name: "Lavender text", token: "--accent-text" },
  { name: "Text", token: "--text" },
  { name: "Secondary text", token: "--text-muted" },
  { name: "Muted text", token: "--text-faint" },
  { name: "Border", token: "--line-strong" },
  { name: "Error", token: "--danger" },
];

function Section({ title, children, wide = false }: { title: string; children: ReactNode; wide?: boolean }) {
  return (
    <section className={`${styles.section} ${wide ? styles.wide : ""}`}>
      <h2 className={styles.sectionTitle}>{title}</h2>
      <div className={styles.sectionBody}>{children}</div>
    </section>
  );
}

function Kit({ role, setRole }: { role: ShellRole; setRole: (r: ShellRole) => void }) {
  const toast = useToast();
  const [theme, setTheme] = useState("system");
  const [project, setProject] = useState<string | null>("p3");
  const [clippedProject, setClippedProject] = useState<string | null>(null);
  const [emptyProject, setEmptyProject] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [tab, setTab] = useState("active");
  const [lastRow, setLastRow] = useState<string | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") delete root.dataset.theme;
    else root.dataset.theme = theme;
  }, [theme]);

  const projectColumns: TableColumn<ProjectRow>[] = [
    {
      key: "name",
      header: "Project",
      render: (r) => (
        <span className={styles.projectCell}>
          <span className={styles.swatch} style={projectColorStyle(r.color)} aria-hidden="true" />
          {r.name}
          <CellNote>{r.client}</CellNote>
        </span>
      ),
    },
    { key: "type", header: "Type", width: "120px", hideOnMobile: true, render: (r) => r.type },
    { key: "hours", header: "Hours", width: "96px", numeric: true, render: (r) => formatMinutes(r.hours) },
    {
      key: "budget",
      header: "Budget",
      width: "96px",
      numeric: true,
      hideOnMobile: true,
      render: (r) => (r.budget ? formatMinutes(r.budget) : null),
    },
    {
      key: "fee",
      header: "Fee",
      width: "112px",
      numeric: true,
      hideOnMobile: true,
      render: (r) => (r.fee ? dollars(r.fee) : null),
    },
  ];

  const peopleColumns: TableColumn<PersonRow>[] = [
    { key: "name", header: "Name", render: (r) => r.name },
    { key: "email", header: "Email", hideOnMobile: true, render: (r) => <span className={styles.muted}>{r.email}</span> },
    { key: "role", header: "Role", width: "96px", render: (r) => r.role },
    { key: "billable", header: "Billable rate", width: "112px", numeric: true, hideOnMobile: true, render: (r) => dollars(r.billable) },
    { key: "cost", header: "Cost rate", width: "96px", numeric: true, hideOnMobile: true, render: (r) => dollars(r.cost) },
    { key: "capacity", header: "Hours a week", width: "112px", numeric: true, render: (r) => r.capacity },
  ];

  const shown = PROJECTS.filter((p) => (tab === "active" ? !p.archived : p.archived));
  const totalMinutes = shown.reduce((s, p) => s + p.hours, 0);

  return (
    <div className={styles.kit}>
      <div className={styles.kitHead}>
        <h2 className={styles.kitTitle}>Components</h2>
        <div className={styles.kitControls}>
          <Field label="Theme" inline>
            <Select
              size="sm"
              value={theme}
              onChange={(e) => setTheme(e.target.value)}
              options={[
                { value: "system", label: "System" },
                { value: "light", label: "Light" },
                { value: "dark", label: "Dark" },
              ]}
            />
          </Field>
          <Field label="Role" inline>
            <Select
              size="sm"
              value={role}
              onChange={(e) => setRole(e.target.value as ShellRole)}
              options={[
                { value: "owner", label: "Owner" },
                { value: "admin", label: "Admin" },
                { value: "manager", label: "Manager" },
                { value: "member", label: "Member" },
              ]}
            />
          </Field>
        </div>
      </div>

      <Section title="Type">
        <div className={styles.typeRamp}>
          <p className={styles.typeDisplay}>November 30 to December 6</p>
          <p className={styles.typeFigure}>36:00</p>
          <p className={styles.typeSection}>Closed months</p>
          <p>Body, Inter 13. Entries in a closed month cannot be added, changed or deleted.</p>
          <p className={styles.typeLabel}>Label, Inter 13 medium</p>
          <p className={styles.typeCaption}>Caption, Inter 12. Numbers use tabular figures: 1:30, 12:45, $1,250.00.</p>
        </div>
      </Section>

      <Section title="Color" wide>
        <div className={styles.swatches}>
          {SWATCHES.map((c) => (
            <div key={c.token} className={styles.swatchCard}>
              <span className={styles.swatchChip} style={{ background: `var(${c.token})` }} />
              <span className={styles.swatchName}>{c.name}</span>
              <span className={styles.swatchToken}>{c.token}</span>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Glass" wide>
        <div className={styles.glassStage}>
          <span className={styles.glassShapeA} aria-hidden="true" />
          <span className={styles.glassShapeB} aria-hidden="true" />
          <div className={`${styles.glassSample} glass`}>
            <p className={styles.glassTitle}>Top bar, bottom bar and toasts</p>
            <p className={styles.glassText}>White 74 percent, blur 24px, saturation 170 percent. Warm black text on it measures 9.4:1 over a warm black block.</p>
          </div>
          <div className={`${styles.glassSample} glass-menu`}>
            <p className={styles.glassTitle}>Menus, popovers and dialogs</p>
            <p className={styles.glassText}>White 84 percent, so secondary text holds 5.3:1. A popover inside a dialog is solid.</p>
          </div>
        </div>
      </Section>

      <Section title="Buttons">
        <div className={styles.row}>
          <Button variant="highlight" icon={<IconAdd />} shortcut="N">
            New entry
          </Button>
          <Button variant="primary">Save</Button>
          <Button variant="secondary">Today</Button>
          <Button variant="quiet">Cancel</Button>
          <Button variant="dangerQuiet">Delete</Button>
          <Button variant="danger">Reopen month</Button>
        </div>
        <div className={styles.row}>
          <Button variant="highlight" size="sm" icon={<IconAdd size={16} />}>
            New entry
          </Button>
          <Button variant="primary" size="sm">
            Save
          </Button>
          <Button variant="secondary" size="sm">
            Today
          </Button>
          <Button variant="quiet" size="sm">
            Cancel
          </Button>
        </div>
        <div className={styles.row}>
          <Button variant="primary" loading>
            Saving
          </Button>
          <Button variant="secondary" loading>
            Importing
          </Button>
          <Button variant="primary" disabled>
            Save
          </Button>
          <Button variant="secondary" disabled>
            Today
          </Button>
        </div>
      </Section>

      <Section title="Icon buttons">
        <p className={styles.caption}>Each has an accessible name and a tooltip on hover and keyboard focus.</p>
        <div className={styles.row}>
          <IconButton variant="secondary" size="sm" label="Previous week" icon={<IconPrevious size={16} />} />
          <IconButton variant="secondary" size="sm" label="Next week" icon={<IconNext size={16} />} />
          <IconButton variant="secondary" size="sm" label="Copy entries from last week" icon={<IconCopy size={16} />} />
          <IconButton label="Search" icon={<IconSearch />} />
          <IconButton label="Edit project" icon={<IconEdit />} />
          <IconButton label="Duplicate entry" icon={<IconDuplicate />} />
          <IconButton label="Archive project" icon={<IconArchive />} />
          <IconButton label="Restore project" icon={<IconRestore />} />
          <IconButton label="Rates for Casey Moreno" icon={<IconRates />} />
          <IconButton label="Delete entry" icon={<IconDelete />} variant="dangerQuiet" />
          <IconButton label="Add task" icon={<IconAdd size={16} />} variant="primary" size="sm" />
        </div>
      </Section>

      <Section title="Fields">
        <div className={styles.form}>
          <Field label="Client name">
            <Input defaultValue="Acme Health" />
          </Field>
          <Field label="Duration" hint="Enter 1.5 or 1:30.">
            <Input placeholder="0:00" inputMode="decimal" />
          </Field>
          <Field label="Duration" error="Use hours and minutes, such as 1:30. Minutes must be under 60.">
            <Input defaultValue="1:75" />
          </Field>
          <Field label="Billable rate" hint="Set by the owner.">
            <Input defaultValue="$150.00" disabled />
          </Field>
          <Field label="Note">
            <Textarea defaultValue="Revised the homepage hero and the services page layout." rows={3} />
          </Field>
        </div>
      </Section>

      <Section title="Selects">
        <div className={styles.form}>
          <Field label="Project type">
            <Select
              defaultValue="retainer"
              options={[
                { value: "retainer", label: "Retainer" },
                { value: "fixed", label: "Fixed fee" },
                { value: "hourly", label: "Hourly" },
                { value: "internal", label: "Internal" },
              ]}
            />
          </Field>
          <Field label="Rollover" hint="Unused hours move to the next month.">
            <Select
              defaultValue=""
              placeholder="Choose a rollover"
              options={[
                { value: "none", label: "None" },
                { value: "1", label: "One month" },
                { value: "3", label: "Three months" },
              ]}
            />
          </Field>
          <Field label="Role" error="Choose a role.">
            <Select defaultValue="" placeholder="Choose a role" options={[{ value: "member", label: "Member" }]} />
          </Field>
          <Field label="Time zone">
            <Select disabled defaultValue="ct" options={[{ value: "ct", label: "Central Time (Chicago)" }]} />
          </Field>
        </div>
      </Section>

      <Section title="Project picker">
        <div className={styles.form}>
          <Field label="Project" hint="Type part of a project or client name.">
            <Combobox options={PROJECT_OPTIONS} value={project} onChange={setProject} placeholder="Find a project" />
          </Field>
          <Field label="Project">
            <Combobox
              id="demo-combobox-open"
              options={PROJECT_OPTIONS}
              value={emptyProject}
              onChange={setEmptyProject}
              placeholder="Find a project"
            />
          </Field>
          <Field label="Project" error="Choose a project.">
            <Combobox options={PROJECT_OPTIONS} value={null} onChange={() => {}} placeholder="Find a project" />
          </Field>
        </div>
        {/* A panel that scrolls, like the calendar's Log time panel: the open list is not clipped. */}
        <div className={`${styles.clipPanel} glass-menu`} data-testid="clip-panel">
          <Field label="Project in a panel that scrolls">
            <Combobox
              id="demo-combobox-clipped"
              options={PROJECT_OPTIONS}
              value={clippedProject}
              onChange={setClippedProject}
              placeholder="Search projects"
            />
          </Field>
        </div>
      </Section>

      <Section title="Tabs and tables" wide>
        <Tabs
          aria-label="Project status"
          value={tab}
          onChange={setTab}
          items={[
            { value: "active", label: "Active", count: PROJECTS.filter((p) => !p.archived).length },
            { value: "archived", label: "Archived", count: PROJECTS.filter((p) => p.archived).length },
          ]}
        >
          <Table
            tableKey="gallery.projects"
            caption="Projects"
            columns={projectColumns}
            rows={shown}
            rowKey={(r) => r.id}
            rowMuted={(r) => Boolean(r.archived)}
            onRowClick={(r) => setLastRow(r.name)}
            footer={{ name: "Total", hours: formatMinutes(totalMinutes) }}
          />
        </Tabs>
        <p className={styles.caption}>{lastRow ? `Opened ${lastRow}.` : "Rows in the first table open the project. Rows in the second are read only."}</p>
        <Table tableKey="gallery.people" caption="People" columns={peopleColumns} rows={PEOPLE} rowKey={(r) => r.id} />
      </Section>

      <Section title="Project colors" wide>
        <div className={styles.colors}>
          {PROJECTS.slice(0, 6)
            .concat([
              { id: "8", name: "Analytics setup", client: "Bluewater", type: "", color: 6, hours: 0, budget: null, fee: null },
              { id: "9", name: "Email program", client: "Orchard Lane", type: "", color: 8, hours: 0, budget: null, fee: null },
              { id: "10", name: "Monthly reporting", client: "Fieldstone", type: "", color: 3, hours: 0, budget: null, fee: null },
              { id: "11", name: "Local listings", client: "Pinecrest", type: "", color: 4, hours: 0, budget: null, fee: null },
            ])
            .sort((a, b) => a.color - b.color)
            .map((p) => (
              <div key={p.id} className={styles.colorBlock} style={projectColorStyle(p.color)}>
                <span className={styles.colorName}>{p.name}</span>
                <span className={styles.colorMeta}>
                  {p.client}, color {p.color}
                </span>
              </div>
            ))}
        </div>
      </Section>

      <Section title="Dialog">
        <div className={styles.row}>
          <Button onClick={() => setDialogOpen(true)}>Open dialog</Button>
        </div>
        <Dialog
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
          title="Archive client"
          description="Acme Health has 2 active projects. Archive those projects first."
          footer={
            <>
              <Button variant="quiet" onClick={() => setDialogOpen(false)}>
                Cancel
              </Button>
              <Button variant="danger" onClick={() => setDialogOpen(false)}>
                Archive client
              </Button>
            </>
          }
        >
          <Field label="Reason" hint="Saved in the audit log.">
            <Input placeholder="Contract ended" data-autofocus />
          </Field>
        </Dialog>
      </Section>

      <Section title="Toasts">
        <div className={styles.stack}>
          <ToastPreview message="Entry deleted." action={{ label: "Undo", onClick: () => {} }} />
          <ToastPreview message="This month is closed." tone="error" />
        </div>
        <div className={styles.row}>
          <Button onClick={() => toast.show({ message: "Entry saved." })}>Show toast</Button>
          <Button onClick={() => toast.show({ message: "This month is closed.", tone: "error" })}>Show error toast</Button>
        </div>
      </Section>

      <Section title="Empty state">
        <EmptyState
          title="No clients"
          description="Add a client, then create its projects."
          action={
            <Button variant="primary" size="sm" icon={<IconAdd size={16} />}>
              Add client
            </Button>
          }
        />
      </Section>
    </div>
  );
}
