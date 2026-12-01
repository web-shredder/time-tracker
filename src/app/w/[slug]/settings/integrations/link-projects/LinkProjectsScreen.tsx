"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { confirmAsanaLinks, loadLinkScreen, unlinkAsanaProject, type LinkedRow, type LinkRow } from "@/server/asana/actions";
import { AsanaMark } from "@/ui/AsanaMark";
import { Button } from "@/ui/Button";
import { Combobox } from "@/ui/Combobox";
import { IconButton } from "@/ui/IconButton";
import { IconBack, IconCheck, IconUnlink } from "@/ui/icons";
import { Logo } from "@/ui/Logo";
import { useToast } from "@/ui/Toast";
import { useRun } from "../../../_manage/shared";
import styles from "../../../_manage/manage.module.css";
import own from "../integrations.module.css";

type Data = { rows: LinkRow[]; linked: LinkedRow[]; asanaProjects: { gid: string; name: string }[]; linkedCount: number };

const REASON: Record<string, string> = {
  client_and_project: "Suggested: client and project names match",
  client: "Suggested: client name matches",
  project: "Suggested: project name matches",
};

export function LinkProjectsScreen({ slug, initial, error }: { slug: string; initial: Data | null; error: string | null }) {
  const [data, setData] = useState<Data | null>(initial);
  // The Asana project chosen per tracker project: the suggestion until the person picks another.
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const toast = useToast();
  const { run, pending } = useRun();

  const options = useMemo(() => (data?.asanaProjects ?? []).map((p) => ({ value: p.gid, label: p.name, leading: <AsanaMark size={14} /> })), [data]);
  const pick = (r: LinkRow) => chosen[r.projectId] ?? r.suggestion?.asanaProjectGid ?? null;
  const suggested = (data?.rows ?? []).filter((r) => pick(r));

  async function reload() {
    const r = await loadLinkScreen(slug);
    if (r.ok) {
      setData(r);
      setChosen({});
    }
  }

  function confirm(pairs: { projectId: string; asanaProjectGid: string }[]) {
    run(() => confirmAsanaLinks(slug, pairs), {
      onOk: (r) => (toast.show({ message: r.linked === 1 ? "1 project linked." : `${r.linked} projects linked.` }), void reload()),
    });
  }

  return (
    <div className={styles.page}>
      <Link href={`/w/${slug}/settings/integrations`} className={styles.back}>
        <IconBack size={14} />
        Asana
      </Link>
      <div className={styles.head}>
        <div className={styles.titleBlock}>
          <h1 className={styles.title}>Link projects</h1>
          <p className={styles.subtitle}>
            Each project without an Asana link, with the Asana project whose name contains its client or project name. Confirm a row, or choose another Asana project first.
          </p>
        </div>
      </div>

      {error || !data ? (
        <p className={styles.muted}>{error ?? "Asana could not be read."}</p>
      ) : (
        <div className={styles.sections}>
          <section className={styles.section} style={{ gridTemplateColumns: "minmax(0, 1fr)" }}>
            <div className={own.toolbar}>
              <h2 className={styles.sectionTitle}>Projects without a link</h2>
              {suggested.length > 0 ? (
                <Button
                  variant="primary"
                  size="sm"
                  loading={pending}
                  onClick={() => confirm(suggested.map((r) => ({ projectId: r.projectId, asanaProjectGid: pick(r)! })))}
                >
                  {suggested.length === 1 ? "Confirm 1 link" : `Confirm ${suggested.length} links`}
                </Button>
              ) : null}
            </div>
            {data.rows.length === 0 ? (
              <p className={styles.muted}>Every active project has an Asana link.</p>
            ) : (
              <div style={{ overflowX: "auto" }}>
                <table className={own.table}>
                  <thead>
                    <tr>
                      <th>Project</th>
                      <th>Asana project</th>
                      <th>
                        <span className="visually-hidden">Confirm</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows.map((r) => {
                      const gid = pick(r);
                      const isSuggestion = gid !== null && gid === r.suggestion?.asanaProjectGid && !chosen[r.projectId];
                      const asanaName = data.asanaProjects.find((p) => p.gid === gid)?.name ?? "";
                      return (
                        <tr key={r.projectId}>
                          <td>
                            <div className={own.projectCell}>
                              <Logo name={r.clientName} src={r.clientLogoUrl} size={20} />
                              <div className={own.names}>
                                <span className={own.client} title={r.clientName}>
                                  {r.clientName}
                                </span>
                                <span className={own.secondary} title={r.projectName}>
                                  {r.projectName}
                                </span>
                              </div>
                            </div>
                          </td>
                          <td className={own.pickCell}>
                            <Combobox
                              aria-label={`Asana project for ${r.clientName}, ${r.projectName}`}
                              options={options}
                              value={gid}
                              placeholder="Search Asana projects"
                              emptyText="No Asana project matches."
                              onChange={(v) => setChosen((c) => ({ ...c, [r.projectId]: v }))}
                            />
                            {isSuggestion && r.suggestion ? <span className={own.secondary}>{REASON[r.suggestion.reason]}</span> : null}
                          </td>
                          <td>
                            {gid ? (
                              <IconButton
                                size="sm"
                                variant="secondary"
                                label={`Link ${r.projectName} to ${asanaName}`}
                                icon={<IconCheck />}
                                disabled={pending}
                                onClick={() => confirm([{ projectId: r.projectId, asanaProjectGid: gid }])}
                              />
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className={styles.section} style={{ gridTemplateColumns: "minmax(0, 1fr)" }}>
            <h2 className={styles.sectionTitle}>Linked projects</h2>
            {data.linked.length === 0 ? (
              <p className={styles.muted}>No project is linked yet.</p>
            ) : (
              <div style={{ overflowX: "auto" }}>
                <table className={own.table}>
                  <thead>
                    <tr>
                      <th>Project</th>
                      <th>Asana project</th>
                      <th>
                        <span className="visually-hidden">Unlink</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.linked.map((l) => (
                      <tr key={`${l.projectId}-${l.asanaProjectGid}`}>
                        <td>
                          <div className={own.projectCell}>
                            <Logo name={l.clientName} src={l.clientLogoUrl} size={20} />
                            <div className={own.names}>
                              <span className={own.client}>{l.clientName}</span>
                              <span className={own.secondary}>{l.projectName}</span>
                            </div>
                          </div>
                        </td>
                        <td>
                          <span className={own.board}>
                            <AsanaMark size={14} />
                            <a href={`https://app.asana.com/0/${l.asanaProjectGid}/list`} target="_blank" rel="noopener noreferrer">
                              {l.asanaProjectName}
                            </a>
                          </span>
                        </td>
                        <td>
                          <IconButton
                            size="sm"
                            label={`Unlink ${l.asanaProjectName} from ${l.projectName}`}
                            icon={<IconUnlink />}
                            disabled={pending}
                            onClick={() =>
                              run(() => unlinkAsanaProject(slug, l.projectId, l.asanaProjectGid), {
                                success: "Link removed.",
                                onOk: () => void reload(),
                              })
                            }
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
