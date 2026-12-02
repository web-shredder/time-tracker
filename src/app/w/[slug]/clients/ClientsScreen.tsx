"use client";

import { useRouter } from "next/navigation";
import { useOptimistic, useRef, useState } from "react";
import type { Role } from "@/lib/session";
import { formatHours } from "@/domain/money";
import { money } from "../reports/_parts/format";
import { matchWords } from "@/domain/search";
import {
  createClient,
  removeClientLogo,
  setClientActive,
  setClientWebsite,
  updateClient,
  uploadClientLogo,
} from "@/server/clients";
import type { ClientListRow } from "@/server/lists";
import { Button } from "@/ui/Button";
import { IconButton } from "@/ui/IconButton";
import { IconAdd, IconArchive, IconContacts, IconDelete, IconEdit, IconProjects, IconRestore, IconUploadImage } from "@/ui/icons";
import { Logo } from "@/ui/Logo";
import { Dialog } from "@/ui/Dialog";
import { EmptyState } from "@/ui/EmptyState";
import { HelpTextLink } from "@/app/help/HelpLink";
import { Field, Input } from "@/ui/Field";
import { Tabs } from "@/ui/Tabs";
import { useToast } from "@/ui/Toast";
import { Tooltip } from "@/ui/Tooltip";
import tableStyles from "@/ui/Table.module.css";
import { HeadCell, SizedTable } from "@/ui/columns/SizedTable";
import { useColumnSizing, type ColumnSpec } from "@/ui/columns/useColumnSizing";
import { Switch } from "@/ui/Switch";
import { useCreate } from "../_create/CreateProvider";
import { countText, LastEntry, onRowsKeyDown, RowMenu, SearchField, SortHead, useStickyHead, useUrlState, type SortDir } from "../_lists/parts";
import styles from "../_lists/lists.module.css";
import manageStyles from "../_manage/manage.module.css";
import { setClientParent } from "@/server/groups";
import { Combobox } from "@/ui/Combobox";
import { FormError, useEditing, useRun } from "../_manage/shared";

export type ClientRow = ClientListRow & {
  monthMinutes: number;
  lastEntryOn: string | null;
  /** The monthly fees of the client's active retainers; null when none or not visible. */
  monthlyFeesCents: number | null;
};

const STATUSES = ["active", "inactive", "all"] as const;

/**
 * "Example Client A is inactive. 2 projects archived. 1 child client made inactive." A count of 0
 * leaves its sentence out.
 */
function clientStateMessage(name: string, active: boolean, projects: number, children = 0): string {
  let text = `${name} is ${active ? "active" : "inactive"}.`;
  if (projects > 0) text += ` ${projects} ${projects === 1 ? "project" : "projects"} ${active ? "restored" : "archived"}.`;
  if (children > 0) text += ` ${children} child ${children === 1 ? "client" : "clients"} made ${active ? "active" : "inactive"}.`;
  return text;
}

const byText = (a: string, b: string) => a.localeCompare(b, "en", { sensitivity: "base" });

function sortClients(rows: ClientRow[], sort: string, dir: SortDir): ClientRow[] {
  const value = (r: ClientRow): number | string | null =>
    sort === "projects" ? r.activeProjects : sort === "month" ? r.monthMinutes : sort === "last" ? r.lastEntryOn : sort === "fees" ? r.monthlyFeesCents : null;
  return [...rows].sort((a, b) => {
    if (sort !== "client") {
      const va = value(a);
      const vb = value(b);
      if ((va === null) !== (vb === null)) return va === null ? 1 : -1;
      if (va !== null && vb !== null && va !== vb) {
        const c = typeof va === "number" ? va - (vb as number) : String(va).localeCompare(String(vb));
        return dir === "asc" ? c : -c;
      }
      return byText(a.name, b.name);
    }
    const c = byText(a.name, b.name);
    return dir === "asc" ? c : -c;
  });
}

export function ClientsScreen({ slug, rows, today, seesFees, role }: { slug: string; rows: ClientRow[]; today: string; seesFees: boolean; role: Role }) {
  const [asking, setAsking] = useState<{ row: ClientRow; active: boolean; children: ClientRow[] } | null>(null);
  const router = useRouter();
  const create = useCreate();
  const pageRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  useStickyHead(pageRef, headRef);
  const [view, setView] = useUrlState({ q: "", status: "active", sort: "client", dir: "asc", tree: "1" });
  const status = (STATUSES as readonly string[]).includes(view.status) ? view.status : "active";
  const editing = useEditing<ClientRow | null>();
  const { run } = useRun();
  const toast = useToast();
  // Making a client inactive archives its active projects, so the counts move at once. Making it
  // active restores only the projects archived with it; the counts update when the page refreshes.
  const [list, setList] = useOptimistic(rows, (current, change: { id: string; archived: boolean }) =>
    current.map((r) =>
      r.id !== change.id
        ? r
        : change.archived
          ? { ...r, archived: true, activeProjects: 0, archivedProjects: r.archivedProjects + r.activeProjects }
          : { ...r, archived: false },
    ),
  );

  /**
   * Flips one client's state in place, then offers Undo. Inactive archives the client's active
   * projects; Undo makes it active, which restores exactly those projects. A refusal puts the
   * switch back.
   */
  function setActive(row: ClientRow, active: boolean, children?: boolean) {
    // A parent with child clients asks in the same confirmation whether the children follow.
    if (children === undefined) {
      const kids = rows.filter((c) => c.parentId === row.id && (active ? c.archived : !c.archived));
      if (kids.length > 0) {
        setAsking({ row, active, children: kids });
        return;
      }
    }
    run(() => setClientActive(slug, row.id, active, children === true), {
      optimistic: () => setList({ id: row.id, archived: !active }),
      onOk: (r) => {
        toast.show({
          message: clientStateMessage(row.name, active, r.projects, r.clients),
          action: { label: "Undo", onClick: () => setActive({ ...row, archived: !active }, !active, children === true) },
        });
      },
      onError: (error) => {
        toast.show({ message: error, tone: "error" });
      },
    });
  }

  const matches = list.filter((r) => matchWords(view.q, r.name, r.websiteDomain));
  const active = matches.filter((r) => !r.archived);
  const inactive = matches.filter((r) => r.archived);
  const sorted = sortClients(status === "active" ? active : status === "inactive" ? inactive : matches, view.sort, view.dir as SortDir);
  const nameOf = new Map(rows.map((r) => [r.id, r.name]));
  const hasChildren = new Set(rows.filter((r) => r.parentId).map((r) => r.parentId as string));
  // As a tree (sorted by name): each child right under its parent, indented. A child whose parent
  // is filtered out stays at the top level with its parent's name.
  const asTree = view.tree === "1" && view.sort === "client";
  const shown: (ClientRow & { depth: 0 | 1 })[] = (() => {
    if (!asTree) return sorted.map((r) => ({ ...r, depth: 0 as const }));
    const ids = new Set(sorted.map((r) => r.id));
    const out: (ClientRow & { depth: 0 | 1 })[] = [];
    for (const r of sorted) {
      if (r.parentId && ids.has(r.parentId)) continue;
      out.push({ ...r, depth: 0 });
      for (const c of sorted) if (c.parentId === r.id) out.push({ ...c, depth: 1 });
    }
    return out;
  })();

  const specs: ColumnSpec[] = [
    { key: "name", min: 200, sticky: true },
    { key: "status", width: 124 },
    { key: "projects", width: 128, hide: "phone" },
    { key: "month", width: 112, hide: "phone" },
    { key: "last", width: 120, hide: "narrow" },
    ...(seesFees ? [{ key: "fees", width: 128, hide: "narrow" as const }] : []),
    { key: "website", width: 176, hide: "wide" },
    { key: "menu", width: 52, resizable: false },
  ];
  const sizing = useColumnSizing("clients.list", specs);
  const sort = (col: string, dir: SortDir) => setView({ sort: col, dir });
  const openClient = (r: ClientRow) => router.push(`/w/${slug}/projects?client=${r.id}&status=all`);
  const monthTitle = role === "manager" ? "Hours logged this month. On projects you do not manage, only your own hours." : "Hours logged this month by everyone.";

  return (
    <div className={styles.page} ref={pageRef}>
      <div className={styles.stickyHead} ref={headRef}>
        <div className={styles.headRow}>
          <h1 className={styles.title}>Clients</h1>
          <div className={styles.headActions}>
            <Button variant="primary" icon={<IconAdd />} onClick={() => create?.openClient()}>
              New client
            </Button>
          </div>
        </div>
        <div className={styles.toolbar} role="search" aria-label="Find clients">
          <SearchField value={view.q} onChange={(q) => setView({ q })} label="Search clients" placeholder="Search clients" />
          <Tabs
            aria-label="Client status"
            size="sm"
            value={status}
            onChange={(next) => setView({ status: next })}
            items={[
              { value: "active", label: "Active", count: active.length },
              { value: "inactive", label: "Inactive", count: inactive.length },
              { value: "all", label: "All", count: matches.length },
            ]}
          />
          {hasChildren.size > 0 ? (
            <div className={styles.toolbarGroup}>
              <Switch
                checked={view.tree === "1"}
                text="Show as tree"
                label="Show child clients under their parent"
                disabled={view.sort !== "client"}
                onChange={(v) => setView({ tree: v ? "1" : "0" })}
              />
            </div>
          ) : null}
          <div className={styles.toolbarEnd}>
            <span className={styles.count} aria-live="polite">
              {countText(shown.length, "client", "clients")}
            </span>
          </div>
        </div>
      </div>

      {shown.length > 0 ? (
        <SizedTable sizing={sizing} cardClassName={tableStyles.scroller} className={`${tableStyles.table} ${tableStyles.clickable} ${styles.table}`} caption="Clients">
          <thead>
            <tr>
              <SortHead sizing={sizing} col="client" label="Client" sort={view.sort} dir={view.dir as SortDir} onSort={sort} />
              <HeadCell sizing={sizing} col="status" label="Status">
                Status
              </HeadCell>
              <SortHead sizing={sizing} col="projects" label="Active projects" numeric firstDir="desc" sort={view.sort} dir={view.dir as SortDir} onSort={sort} />
              <SortHead sizing={sizing} col="month" label="This month" title={monthTitle} numeric firstDir="desc" sort={view.sort} dir={view.dir as SortDir} onSort={sort} />
              <SortHead sizing={sizing} col="last" label="Last entry" firstDir="desc" sort={view.sort} dir={view.dir as SortDir} onSort={sort} />
              {seesFees ? <SortHead sizing={sizing} col="fees" label="Monthly fees" numeric firstDir="desc" sort={view.sort} dir={view.dir as SortDir} onSort={sort} /> : null}
              <HeadCell sizing={sizing} col="website" label="Website">
                Website
              </HeadCell>
              <HeadCell sizing={sizing} col="menu" label="Actions">
                <span className="visually-hidden">Actions</span>
              </HeadCell>
            </tr>
          </thead>
          <tbody onKeyDown={onRowsKeyDown}>
            {shown.map((r, i) => (
              <tr
                key={r.id}
                className={styles.row}
                data-list-row=""
                data-muted={r.archived ? "" : undefined}
                tabIndex={i === 0 ? 0 : -1}
                onClick={() => openClient(r)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && e.target === e.currentTarget) openClient(r);
                }}
              >
                <td {...sizing.cell("name")}>
                  <span className={styles.nameCell} data-depth={r.depth || undefined}>
                    <span className={styles.rowLogo}>
                      <Logo name={r.name} src={r.logoUrl} size={20} />
                    </span>
                    <Tooltip label={r.parentId && r.depth === 0 ? `${r.name}, under ${nameOf.get(r.parentId) ?? ""}` : r.name} ifTruncated>
                      <span className={styles.names} data-truncate="">
                        <span className={styles.primary}>{r.name}</span>
                        {r.parentId && r.depth === 0 ? <span className={styles.secondary}>under {nameOf.get(r.parentId)}</span> : null}
                      </span>
                    </Tooltip>
                  </span>
                </td>
                <td {...sizing.cell("status")} onClick={(e) => e.stopPropagation()}>
                  <Switch
                    checked={!r.archived}
                    onChange={(next) => setActive(r, next)}
                    label={`${r.name} is ${r.archived ? "inactive" : "active"}`}
                    text={r.archived ? "Inactive" : "Active"}
                  />
                </td>
                <td {...sizing.cell("projects", tableStyles.numeric)}>
                  {r.activeProjects ? r.activeProjects : null}
                  {r.archivedProjects ? <span className={styles.faint}>{r.activeProjects ? " " : ""}+{r.archivedProjects} archived</span> : null}
                </td>
                <td {...sizing.cell("month", tableStyles.numeric)}>{r.monthMinutes > 0 ? formatHours(r.monthMinutes) : null}</td>
                <td {...sizing.cell("last")}>
                  <LastEntry date={r.lastEntryOn} today={today} />
                </td>
                {seesFees ? (
                  <td {...sizing.cell("fees", tableStyles.numeric)}>{r.monthlyFeesCents ? money(r.monthlyFeesCents) : null}</td>
                ) : null}
                <td {...sizing.cell("website")}>{r.websiteDomain ? <span className={styles.muted}>{r.websiteDomain}</span> : null}</td>
                <td {...sizing.cell("menu")}>
                  <RowMenu
                    label={`Actions for ${r.name}`}
                    items={[
                      ...(r.archived
                        ? []
                        : [{ kind: "button" as const, label: "Add project", icon: <IconAdd size={16} />, onSelect: () => create?.openProject({ clientId: r.id }) }]),
                      { kind: "link", label: "Show projects", href: `/w/${slug}/projects?client=${r.id}&status=all`, icon: <IconProjects size={16} /> },
                      { kind: "link", label: "Contacts", href: `/w/${slug}/clients/${r.id}`, icon: <IconContacts size={16} /> },
                      { kind: "button", label: "Edit", icon: <IconEdit size={16} />, onSelect: () => editing.start(r) },
                      r.archived
                        ? { kind: "button", label: "Make active", icon: <IconRestore size={16} />, onSelect: () => setActive(r, true) }
                        : { kind: "button", label: "Make inactive", icon: <IconArchive size={16} />, onSelect: () => setActive(r, false) },
                    ]}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </SizedTable>
      ) : view.q ? (
        <EmptyState title="No matching clients" description={`No client name matches "${view.q}".`} />
      ) : status === "inactive" ? (
        <EmptyState title="No inactive clients" description="Clients you make inactive are listed here and can be made active again." />
      ) : (
        <EmptyState
          title="No clients"
          description="Add a client, then create its projects."
          footnote={<HelpTextLink topic="setUp" />}
          action={
            <Button variant="primary" size="sm" onClick={() => create?.openClient()}>
              New client
            </Button>
          }
        />
      )}

      {editing.open && editing.item ? (
        <ClientDialog
          key={editing.item.id}
          slug={slug}
          open={editing.open}
          initialId={editing.item.id}
          rows={rows}
          onClose={editing.close}
          onSetActive={setActive}
          canSetParent={role === "owner" || role === "admin"}
        />
      ) : null}
      {asking ? (
        <Dialog
          open
          onClose={() => setAsking(null)}
          width="md"
          title={asking.active ? `Make ${asking.row.name} active` : `Make ${asking.row.name} inactive`}
          description={
            asking.active
              ? `${asking.children.length === 1 ? "1 child client is" : `${asking.children.length} child clients are`} inactive: ${asking.children.map((c) => c.name).join(", ")}. Making them active restores only the ones made inactive with ${asking.row.name}, and their projects archived with them.`
              : `${asking.row.name} has ${asking.children.length === 1 ? "1 active child client" : `${asking.children.length} active child clients`}: ${asking.children.map((c) => c.name).join(", ")}. Making them inactive archives their active projects too.`
          }
          footer={
            <>
              <Button variant="quiet" onClick={() => setAsking(null)}>
                Cancel
              </Button>
              <Button
                onClick={() => {
                  setActive(asking.row, asking.active, false);
                  setAsking(null);
                }}
              >
                Only this client
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  setActive(asking.row, asking.active, true);
                  setAsking(null);
                }}
              >
                {asking.children.length === 1 ? "With 1 child client" : `With ${asking.children.length} child clients`}
              </Button>
            </>
          }
        />
      ) : null}
    </div>
  );
}

function ClientDialog({
  slug,
  open,
  initialId,
  rows,
  onClose,
  onSetActive,
  canSetParent,
}: {
  slug: string;
  open: boolean;
  initialId: string | null;
  rows: ClientRow[];
  onClose: () => void;
  /** The screen's switch action, so the dialog applies the same cascade, toast and Undo. */
  onSetActive: (row: ClientRow, active: boolean) => void;
  /** Owners and admins set a client's parent. */
  canSetParent: boolean;
}) {
  // The dialog reads the client from the live rows, so a logo change shows at once. A new client
  // gets its id on save and stays open when its website has no icon.
  const [id, setId] = useState<string | null>(initialId);
  const client = rows.find((r) => r.id === id) ?? null;
  const [name, setName] = useState(client?.name ?? "");
  const [website, setWebsite] = useState(client?.websiteDomain ?? "");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { run, pending } = useRun();
  const fileRef = useRef<HTMLInputElement>(null);
  const toastApi = useToast();
  const toast = (message: string) => toastApi.show({ message });

  const websiteChanged = website.trim() !== (client?.websiteDomain ?? "");
  const [parentId, setParentId] = useState(client?.parentId ?? "");
  const isParent = client ? rows.some((r) => r.parentId === client.id) : false;
  // A parent is a top-level client: one level deep only.
  const parentOptions = [
    { value: "", label: "No parent" },
    ...rows
      .filter((r) => !r.parentId && r.id !== client?.id && (!r.archived || r.id === parentId))
      .map((r) => ({ value: r.id, label: r.name, leading: <Logo name={r.name} src={r.logoUrl} size={16} /> })),
  ];

  function save() {
    setError(null);
    setNotice(null);
    run(
      async () => {
        let clientId = client?.id ?? null;
        if (clientId) {
          if (name.trim() !== client!.name) {
            const r = await updateClient(slug, clientId, name);
            if (!r.ok) return r;
          }
        } else {
          const r = await createClient(slug, name);
          if (!r.ok) return r;
          clientId = r.id;
          setId(r.id);
        }
        if (canSetParent && parentId !== (client?.parentId ?? "")) {
          const p = await setClientParent(slug, clientId, parentId || null);
          if (!p.ok) return p;
        }
        if (!websiteChanged) return { ok: true as const, missing: null as string | null };
        const w = await setClientWebsite(slug, clientId, website.trim() || null);
        if (!w.ok) return w;
        if (w.domain) setWebsite(w.domain);
        return { ok: true as const, missing: w.domain && !w.logo ? w.domain : null };
      },
      {
        onOk: (r) => {
          if (r.missing) {
            setNotice(`No icon found at ${r.missing}. Upload a logo instead.`);
            return;
          }
          toast(client ? "Client saved." : `Added ${name.trim()}.`);
          onClose();
        },
        onError: setError,
      },
    );
  }

  function upload(file: File) {
    if (!client) return;
    setError(null);
    setNotice(null);
    const data = new FormData();
    data.set("file", file);
    run(() => uploadClientLogo(slug, client.id, data), { success: "Logo uploaded.", onError: setError });
  }

  const source =
    client?.logoUrl && client.logoSource === "fetched" && client.websiteDomain
      ? `From ${client.websiteDomain}`
      : client?.logoUrl
        ? "Uploaded image"
        : "No logo";

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={client ? "Edit client" : "Add client"}
      width="sm"
      footer={
        <div className={manageStyles.footerSplit}>
          {client ? (
            <Button
              variant="quiet"
              disabled={pending}
              onClick={() => {
                onSetActive(client, client.archived);
                onClose();
              }}
            >
              {client.archived ? "Make active" : "Make inactive"}
            </Button>
          ) : (
            <span />
          )}
          <div className={manageStyles.footerEnd}>
            <Button variant="quiet" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" form="client-form" loading={pending}>
              {client ? "Save client" : "Add client"}
            </Button>
          </div>
        </div>
      }
    >
      <form
        id="client-form"
        className={manageStyles.form}
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <Field label="Client name">
          <Input value={name} onChange={(e) => setName(e.target.value)} data-autofocus autoComplete="off" />
        </Field>
        <Field label="Website" hint="The logo is this website's icon.">
          <Input
            value={website}
            placeholder="example.com"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setWebsite(e.target.value)}
          />
        </Field>
        {canSetParent ? (
          <Field
            label="Parent client"
            hint={
              isParent
                ? "This client has child clients, so it cannot have a parent."
                : "An agency partner or parent company. Reports can total it with its child clients."
            }
          >
            <Combobox
              options={parentOptions}
              value={parentId}
              onChange={setParentId}
              placeholder="No parent"
              disabled={isParent}
              aria-label="Parent client"
            />
          </Field>
        ) : null}
        {client ? (
          <div className={manageStyles.logoRow}>
            <Logo name={client.name} src={client.logoUrl} size={32} />
            <span className={manageStyles.logoText}>
              <span className={manageStyles.logoLabel}>Logo</span>
              <span className={manageStyles.logoSource}>{source}</span>
            </span>
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) upload(file);
              }}
            />
            <IconButton
              size="sm"
              label="Upload logo"
              icon={<IconUploadImage size={16} />}
              disabled={pending}
              onClick={() => fileRef.current?.click()}
            />
            <IconButton
              size="sm"
              label="Remove logo"
              icon={<IconDelete size={16} />}
              disabled={pending || !client.logoUrl}
              onClick={() => {
                setError(null);
                setNotice(null);
                run(() => removeClientLogo(slug, client.id), { success: "Logo removed.", onError: setError });
              }}
            />
          </div>
        ) : null}
        {notice ? <p className={manageStyles.note}>{notice}</p> : null}
        <FormError error={error} />
      </form>
    </Dialog>
  );
}
