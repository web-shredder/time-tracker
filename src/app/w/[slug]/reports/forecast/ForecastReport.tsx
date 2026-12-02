import Link from "next/link";
import { forecastTaskList, type EstimateBasis, type Forecast, type ForecastListQuery, type PlacedTask } from "@/domain/asana/forecast";
import { addDays } from "@/domain/zoned";
import type { ForecastResult } from "@/server/reports/forecast";
import { AsanaMark } from "@/ui/AsanaMark";
import { EmptyState } from "@/ui/EmptyState";
import { IconBack, IconOpenExternal } from "@/ui/icons";
import { Tooltip } from "@/ui/Tooltip";
import { dayName, monthName, rangeName } from "../_parts/format";
import styles from "../reports.module.css";
import f from "./forecast.module.css";

// The Forecast report: decisions first (people over their available hours, retainers over their
// remaining hours, tasks the forecast cannot place), then people and clients by week and the
// retainers this month. Every figure links to the tasks behind it (?list=...) or to the report
// its comparison comes from. Asana text is rendered as text only.

type Props = { slug: string; result: ForecastResult; list: ForecastListQuery | null };

/** Minutes as hours with one decimal: the forecast is an estimate, so two decimals would overstate it. */
function h(minutes: number): string {
  const hours = Math.round((minutes / 60) * 10) / 10;
  // 0 is written without a decimal: "0.0" reads as a measured tenth.
  if (hours === 0) return "0";
  return hours.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

/** Below 3 minutes a figure rounds to 0.0 hours, so the cell stays blank. */
const shown = (minutes: number) => minutes >= 3;

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

function readAgo(iso: string | null): string {
  if (!iso) return "Asana has not been read yet.";
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (minutes < 2) return "Asana read a minute ago.";
  if (minutes < 120) return `Asana read ${minutes} minutes ago.`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `Asana read ${hours} hours ago.` : `Asana read ${Math.round(hours / 24)} days ago.`;
}

export function ForecastReport({ slug, result, list }: Props) {
  const base = `/w/${slug}/reports/forecast`;
  if (result.status !== "ok" || !result.forecast) {
    const notConnected = result.status === "not_connected";
    return (
      <section className={styles.report}>
        <header className={styles.head}>
          <h1 className={styles.title}>Forecast</h1>
        </header>
        <EmptyState
          title={notConnected ? "Asana is not connected" : "No Asana projects are linked"}
          description={
            notConnected
              ? "The forecast reads open tasks from Asana. Connect Asana in Settings, then link projects."
              : result.seesEveryone
                ? "The forecast reads open tasks from Asana projects linked to your projects. Link projects to start it."
                : "The forecast reads open tasks from Asana projects linked to the projects you manage. Ask an owner or admin to link an Asana project."
          }
          action={
            result.seesEveryone ? (
              <Link className={f.action} href={notConnected ? `/w/${slug}/settings/integrations` : `/w/${slug}/settings/integrations/link-projects`}>
                <AsanaMark size={14} />
                {notConnected ? "Connect Asana" : "Link projects"}
              </Link>
            ) : undefined
          }
        />
      </section>
    );
  }
  const fc = result.forecast;
  return (
    <section className={styles.report}>
      <header className={styles.head}>
        <div className={styles.titleBlock}>
          <h1 className={styles.title}>Forecast</h1>
          <p className={styles.meta}>
            Next {fc.weekStarts.length} weeks, {rangeName(fc.weekStarts[0], fc.horizonEnd)}. {readAgo(result.lastReadAt)}
          </p>
        </div>
      </header>
      <div className={f.basis}>
        <p>Counts only open tasks with a due date in Asana projects linked to {plural(result.linkedProjects, "project", "projects")}.</p>
        <p>Hours are a task&apos;s estimate, or else the median hours logged on completed tasks in the same section (5 or more), or else the project.</p>
      </div>
      {list ? <TaskList slug={slug} base={base} fc={fc} list={list} /> : <Main slug={slug} base={base} fc={fc} seesEveryone={result.seesEveryone} />}
    </section>
  );
}

function weekLabel(week: string): string {
  return dayName(week);
}

/**
 * The summary when nothing needs a decision. A manager sees only their own available hours, so the
 * sentence speaks for them alone and for the retainers they manage.
 */
export function noDecisionSentence(seesEveryone: boolean): string {
  return seesEveryone
    ? "No person is over their available hours and no retainer is expected past its remaining hours."
    : "You are not over your available hours and no retainer you manage is expected past its remaining hours.";
}

function Main({ slug, base, fc, seesEveryone }: { slug: string; base: string; fc: Forecast; seesEveryone: boolean }) {
  const { overloads, retainersOver, noAssignee, unknownAssignee, noDueDate, noEstimate } = fc.needs;
  const projectsOver = fc.needs.projectsOver ?? [];
  const decisions = overloads.length + retainersOver.length + projectsOver.length;
  const overParts = [
    overloads.length > 0 ? plural(overloads.length, "person week", "person weeks") + " over available hours" : null,
    retainersOver.length > 0 ? plural(retainersOver.length, "retainer", "retainers") + " over remaining hours" : null,
    projectsOver.length > 0 ? plural(projectsOver.length, "project", "projects") + " over the hours budget left" : null,
  ].filter((x): x is string => x !== null);
  const weekEnd = (w: string) => addDays(w, 6);
  const month = monthName(fc.month);
  const peopleRows = fc.people.filter((p) => shown(p.expected) || p.weeks.some((c) => c.available !== null));

  return (
    <>
      <section className={styles.section} aria-labelledby="decisions">
        <div className={styles.sectionHead}>
          <h2 id="decisions" className={styles.sectionTitle}>
            Needs a decision
          </h2>
        </div>
        <p className={styles.summary}>
          {decisions === 0 ? (
            <>{noDecisionSentence(seesEveryone)}</>
          ) : (
            <>
              <span className={styles.mark}>{overParts.length > 1 ? `${overParts.slice(0, -1).join(", ")} and ${overParts.at(-1)}` : overParts[0]}</span>
              , listed below.
            </>
          )}
        </p>
        {decisions > 0 ? (
          <ul className={f.decisionList} aria-label="People, retainers and projects over their hours">
            {overloads.map((o) => (
              <li key={`${o.memberId}|${o.weekStart}`} className={f.decisionItem}>
                <span className={f.decisionName}>{o.name}</span>
                <span className={f.decisionLine}>
                  Week of {weekLabel(o.weekStart)},{" "}
                  <Link className={styles.figureLink} href={`${base}?list=person&member=${o.memberId}&week=${o.weekStart}`}>
                    {h(o.expected)}
                  </Link>{" "}
                  expected,{" "}
                  <Link className={styles.figureLink} href={`/w/${slug}/reports/capacity?from=${o.weekStart}&to=${weekEnd(o.weekStart)}`}>
                    {h(o.available)}
                  </Link>{" "}
                  available, <span className={styles.negative}>{h(o.over)} over</span>
                </span>
              </li>
            ))}
            {retainersOver.map((r) => (
              <li key={r.projectId} className={f.decisionItem}>
                <span className={f.decisionName}>
                  {r.clientName}, {r.projectName}
                </span>
                <span className={f.decisionLine}>
                  {month},{" "}
                  <Link className={styles.figureLink} href={`${base}?list=retainer&project=${r.projectId}`}>
                    {h(r.expected)}
                  </Link>{" "}
                  expected,{" "}
                  <Link className={styles.figureLink} href={`/w/${slug}/reports/retainers?month=${fc.month.slice(0, 7)}`}>
                    {h(r.remainingMinutes ?? 0)}
                  </Link>{" "}
                  remaining, <span className={styles.negative}>{h(-(r.difference ?? 0))} over</span>
                </span>
              </li>
            ))}
            {projectsOver.map((r) => (
              <li key={`p${r.projectId}`} className={f.decisionItem}>
                <span className={f.decisionName}>
                  {r.clientName}, {r.projectName}
                </span>
                <span className={f.decisionLine}>
                  Next {fc.weekStarts.length} weeks,{" "}
                  <Link className={styles.figureLink} href={`${base}?list=project&project=${r.projectId}`}>
                    {h(r.expected)}
                  </Link>{" "}
                  expected,{" "}
                  <Link className={styles.figureLink} href={`/w/${slug}/reports/projects`}>
                    {h(r.remainingMinutes ?? 0)}
                  </Link>{" "}
                  left in the budget, <span className={styles.negative}>{h(-(r.difference ?? 0))} over</span>
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        {decisions > 0 ? (
          <div className={`${styles.card} ${f.decisionCard}`}>
            <table className={`${styles.table} ${f.decisionTable}`}>
              <caption className="visually-hidden">People, retainers and projects over their hours</caption>
              <thead>
                <tr>
                  <th>Person, retainer or project</th>
                  <th className={f.colWhen}>When</th>
                  <th className={`${styles.num} ${f.colFigure}`}>Expected</th>
                  <th className={`${styles.num} ${f.colFigureWide}`}>Available or remaining</th>
                  <th className={`${styles.num} ${f.colFigure}`}>Over</th>
                </tr>
              </thead>
              <tbody>
                {overloads.map((o) => (
                  <tr key={`${o.memberId}|${o.weekStart}`}>
                    <td className={f.name}>{o.name}</td>
                    <td>Week of {weekLabel(o.weekStart)}</td>
                    <td className={styles.num}>
                      <Link className={styles.figureLink} href={`${base}?list=person&member=${o.memberId}&week=${o.weekStart}`}>
                        {h(o.expected)}
                      </Link>
                    </td>
                    <td className={styles.num}>
                      <Link className={styles.figureLink} href={`/w/${slug}/reports/capacity?from=${o.weekStart}&to=${weekEnd(o.weekStart)}`}>
                        {h(o.available)}
                      </Link>
                    </td>
                    <td className={`${styles.num} ${styles.negative}`}>{h(o.over)}</td>
                  </tr>
                ))}
                {retainersOver.map((r) => (
                  <tr key={r.projectId}>
                    <td className={f.name}>
                      {r.clientName}, {r.projectName}
                    </td>
                    <td>{month}</td>
                    <td className={styles.num}>
                      <Link className={styles.figureLink} href={`${base}?list=retainer&project=${r.projectId}`}>
                        {h(r.expected)}
                      </Link>
                    </td>
                    <td className={styles.num}>
                      <Link className={styles.figureLink} href={`/w/${slug}/reports/retainers?month=${fc.month.slice(0, 7)}`}>
                        {h(r.remainingMinutes ?? 0)}
                      </Link>
                    </td>
                    <td className={`${styles.num} ${styles.negative}`}>{h(-(r.difference ?? 0))}</td>
                  </tr>
                ))}
                {projectsOver.map((r) => (
                  <tr key={`p${r.projectId}`}>
                    <td className={f.name}>
                      {r.clientName}, {r.projectName}
                    </td>
                    <td>Next {fc.weekStarts.length} weeks</td>
                    <td className={styles.num}>
                      <Link className={styles.figureLink} href={`${base}?list=project&project=${r.projectId}`}>
                        {h(r.expected)}
                      </Link>
                    </td>
                    <td className={styles.num}>
                      <Link className={styles.figureLink} href={`/w/${slug}/reports/projects`}>
                        {h(r.remainingMinutes ?? 0)}
                      </Link>
                    </td>
                    <td className={`${styles.num} ${styles.negative}`}>{h(-(r.difference ?? 0))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <ul className={f.gaps} aria-label="Tasks the forecast cannot place in full">
          <Gap href={`${base}?list=no-assignee`} count={noAssignee.length} words="with no assignee" />
          <Gap href={`${base}?list=no-due`} count={noDueDate.length} words="with no due date, not counted" />
          <Gap href={`${base}?list=no-estimate`} count={noEstimate.length} words="with no estimate" />
          {unknownAssignee.length > 0 ? <Gap href={`${base}?list=unknown-assignee`} count={unknownAssignee.length} words="assigned to someone not in this workspace" /> : null}
        </ul>
      </section>

      <section className={styles.section} aria-labelledby="people">
        <div className={styles.sectionHead}>
          <h2 id="people" className={styles.sectionTitle}>
            People by week
          </h2>
          <p className={styles.sectionNote}>
            Expected hours over available hours (capacity minus time off and holidays).
            {seesEveryone ? null : " You see your own available hours only."}
          </p>
        </div>
        <div className={styles.card}>
          <table className={`${styles.table} ${f.weekTable}`}>
            <caption className="visually-hidden">Expected and available hours by person and week</caption>
            <thead>
              <tr>
                <th className={f.colName}>Person</th>
                {fc.weekStarts.map((w) => (
                  <th key={w} className={`${styles.num} ${f.colWeek}`}>
                    {weekLabel(w)}
                  </th>
                ))}
                <th className={`${styles.num} ${f.colWeek}`}>Total</th>
              </tr>
            </thead>
            <tbody>
              {peopleRows.map((p) => (
                <tr key={p.memberId}>
                  <td className={f.name}>{p.name}</td>
                  {p.weeks.map((c) => (
                    <td key={c.weekStart} className={`${styles.num} ${f.weekCell}`}>
                      <WeekFigure
                        expected={c.expected}
                        available={c.available}
                        href={`${base}?list=person&member=${p.memberId}&week=${c.weekStart}`}
                      />
                    </td>
                  ))}
                  <td className={`${styles.num} ${f.weekCell}`}>
                    {shown(p.expected) ? (
                      <Link className={styles.figureLink} href={`${base}?list=person&member=${p.memberId}`}>
                        {h(p.expected)}
                      </Link>
                    ) : null}
                  </td>
                </tr>
              ))}
              <NoPersonRow base={base} fc={fc} kind="no-assignee" label="No assignee" />
              <NoPersonRow base={base} fc={fc} kind="unknown-assignee" label="Assignee not in this workspace" />
            </tbody>
          </table>
        </div>
        <p className={styles.note}>
          {h(fc.totals.expected)} expected hours in {plural(fc.totals.placedTasks, "task", "tasks")}: {h(fc.totals.fromEstimate)} from estimates and{" "}
          {h(fc.totals.fromHistory)} from history.
        </p>
      </section>

      {fc.clients.length > 0 ? (
        <section className={styles.section} aria-labelledby="clients">
          <div className={styles.sectionHead}>
            <h2 id="clients" className={styles.sectionTitle}>
              Clients by week
            </h2>
          </div>
          <div className={styles.card}>
            <table className={`${styles.table} ${f.weekTable}`}>
              <caption className="visually-hidden">Expected hours by client and week</caption>
              <thead>
                <tr>
                  <th className={f.colName}>Client</th>
                  {fc.weekStarts.map((w) => (
                    <th key={w} className={`${styles.num} ${f.colWeek}`}>
                      {weekLabel(w)}
                    </th>
                  ))}
                  <th className={`${styles.num} ${f.colWeek}`}>Total</th>
                </tr>
              </thead>
              <tbody>
                {fc.clients.map((c) => (
                  <tr key={c.clientId}>
                    <td className={f.name}>{c.clientName}</td>
                    {c.weeks.map((w) => (
                      <td key={w.weekStart} className={styles.num}>
                        {shown(w.expected) ? (
                          <Link className={styles.figureLink} href={`${base}?list=client&client=${c.clientId}&week=${w.weekStart}`}>
                            {h(w.expected)}
                          </Link>
                        ) : null}
                      </td>
                    ))}
                    <td className={styles.num}>
                      <Link className={styles.figureLink} href={`${base}?list=client&client=${c.clientId}`}>
                        {h(c.expected)}
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {fc.retainers.length > 0 ? (
        <section className={styles.section} aria-labelledby="retainers">
          <div className={styles.sectionHead}>
            <h2 id="retainers" className={styles.sectionTitle}>
              Retainers in {month}
            </h2>
            <p className={styles.sectionNote}>Expected hours from today to the end of the month against the hours left in the allotment.</p>
          </div>
          <div className={styles.card}>
            <table className={styles.table}>
              <caption className="visually-hidden">Expected hours against remaining hours by retainer</caption>
              <thead>
                <tr>
                  <th className={f.colName}>Retainer</th>
                  <th className={styles.num}>Expected</th>
                  <th className={styles.num}>Remaining</th>
                  <th className={styles.num}>Difference</th>
                </tr>
              </thead>
              <tbody>
                {fc.retainers.map((r) => (
                  <tr key={r.projectId}>
                    <td className={f.name}>
                      {r.clientName}, {r.projectName}
                    </td>
                    <td className={styles.num}>
                      <Link className={styles.figureLink} href={`${base}?list=retainer&project=${r.projectId}`}>
                        {h(r.expected)}
                      </Link>
                    </td>
                    <td className={styles.num}>
                      {r.remainingMinutes === null ? (
                        <span className={styles.faint}>No hours set</span>
                      ) : (
                        <Link className={styles.figureLink} href={`/w/${slug}/reports/retainers?month=${fc.month.slice(0, 7)}`}>
                          {h(r.remainingMinutes)}
                        </Link>
                      )}
                    </td>
                    <td className={`${styles.num} ${r.difference !== null && r.difference < 0 ? styles.negative : ""}`}>
                      {r.difference === null ? null : r.difference < 0 ? `${h(-r.difference)} over` : `${h(r.difference)} left`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
      {(fc.projects ?? []).length > 0 ? (
        <section className={styles.section} aria-labelledby="projects">
          <div className={styles.sectionHead}>
            <h2 id="projects" className={styles.sectionTitle}>
              Fixed-fee and hourly projects, next {fc.weekStarts.length} weeks
            </h2>
            <p className={styles.sectionNote}>Expected hours in the next {fc.weekStarts.length} weeks against the hours left in the project&apos;s hours budget today.</p>
          </div>
          <div className={styles.card}>
            <table className={styles.table}>
              <caption className="visually-hidden">Expected hours against the hours budget left by project</caption>
              <thead>
                <tr>
                  <th className={f.colName}>Project</th>
                  <th className={styles.num}>Expected</th>
                  <th className={styles.num}>Left in the budget</th>
                  <th className={styles.num}>Difference</th>
                </tr>
              </thead>
              <tbody>
                {fc.projects.map((r) => (
                  <tr key={r.projectId}>
                    <td className={f.name}>
                      {r.clientName}, {r.projectName}
                    </td>
                    <td className={styles.num}>
                      <Link className={styles.figureLink} href={`${base}?list=project&project=${r.projectId}`}>
                        {h(r.expected)}
                      </Link>
                    </td>
                    <td className={styles.num}>
                      {r.remainingMinutes === null ? (
                        <span className={styles.faint}>No hours budget</span>
                      ) : (
                        <Link className={styles.figureLink} href={`/w/${slug}/reports/projects`}>
                          {h(r.remainingMinutes)}
                        </Link>
                      )}
                    </td>
                    <td className={`${styles.num} ${r.difference !== null && r.difference < 0 ? styles.negative : ""}`}>
                      {r.difference === null ? null : r.difference < 0 ? `${h(-r.difference)} over` : `${h(r.difference)} left`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </>
  );
}

/** Expected hours of tasks with no assignee, or an assignee who is not a person here, by week. */
function NoPersonRow({ base, fc, kind, label }: { base: string; fc: Forecast; kind: "no-assignee" | "unknown-assignee"; label: string }) {
  const tasks = kind === "no-assignee" ? fc.needs.noAssignee : fc.needs.unknownAssignee;
  const weeks = fc.weekStarts.map((w) => ({ week: w, minutes: tasks.reduce((s, t) => s + (t.byWeek[w] ?? 0), 0) }));
  const total = weeks.reduce((s, w) => s + w.minutes, 0);
  if (!shown(total)) return null;
  return (
    <tr>
      <td className={`${f.name} ${styles.faint}`}>{label}</td>
      {weeks.map((w) => (
        <td key={w.week} className={`${styles.num} ${f.weekCell}`}>
          {shown(w.minutes) ? (
            <Link className={styles.figureLink} href={`${base}?list=${kind}&week=${w.week}`}>
              {h(w.minutes)}
            </Link>
          ) : null}
        </td>
      ))}
      <td className={`${styles.num} ${f.weekCell}`}>
        <Link className={styles.figureLink} href={`${base}?list=${kind}`}>
          {h(total)}
        </Link>
      </td>
    </tr>
  );
}

function Gap({ href, count, words }: { href: string; count: number; words: string }) {
  return (
    <li className={f.gap}>
      {count > 0 ? (
        <Link className={f.gapLink} href={href}>
          <span className={f.gapCount}>{count.toLocaleString("en-US")}</span> {count === 1 ? "task" : "tasks"} {words}
        </Link>
      ) : (
        <span className={styles.faint}>
          <span className={f.gapCount}>0</span> tasks {words}
        </span>
      )}
    </li>
  );
}

function WeekFigure({ expected, available, href }: { expected: number; available: number | null; href: string }) {
  const over = available !== null && expected > available;
  if (!shown(expected) && available === null) return null;
  return (
    <span className={f.weekFigure}>
      <span>
        {shown(expected) ? (
          <Link className={`${styles.figureLink} ${over ? styles.negative : ""}`} href={href}>
            {h(expected)}
          </Link>
        ) : null}
      </span>
      {available !== null ? (
        <Tooltip label={`${h(available)} hours available`}>
          <span className={f.weekSub} tabIndex={0}>
            {over ? <span className={styles.negative}>{h(expected - available)} over</span> : <>{h(available - expected)} left</>}
          </span>
        </Tooltip>
      ) : null}
    </span>
  );
}

const BASIS: Record<EstimateBasis, string> = {
  estimate: "Estimate",
  history_section: "From history, section",
  history_project: "From history, project",
  none: "No estimate or history",
};

function listTitle(list: ForecastListQuery, fc: Forecast): string {
  const person = list.kind === "person" ? fc.people.find((p) => p.memberId === list.memberId)?.name : null;
  const client = list.kind === "client" ? fc.clients.find((c) => c.clientId === list.clientId)?.clientName : null;
  const retainer = list.kind === "retainer" ? fc.retainers.find((r) => r.projectId === list.projectId) : null;
  const project = list.kind === "project" ? fc.projects.find((r) => r.projectId === list.projectId) : null;
  const week = "week" in list && list.week ? `, week of ${dayName(list.week)}` : "";
  switch (list.kind) {
    case "no-assignee":
      return `Tasks with no assignee${week}`;
    case "unknown-assignee":
      return `Tasks assigned to someone not in this workspace${week}`;
    case "no-due":
      return "Tasks with no due date";
    case "no-estimate":
      return "Tasks with no estimate";
    case "person":
      return `Tasks for ${person ?? "this person"}${week}`;
    case "unassigned":
      return `Tasks with no person in this workspace${week}`;
    case "client":
      return `Tasks for ${client ?? "this client"}${week}`;
    case "retainer":
      return `Tasks for ${retainer ? `${retainer.clientName}, ${retainer.projectName}` : "this retainer"} in ${monthName(fc.month)}`;
    case "project":
      return `Tasks for ${project ? `${project.clientName}, ${project.projectName}` : "this project"} in the next ${fc.weekStarts.length} weeks`;
  }
}

function TaskList({ base, fc, list }: { slug: string; base: string; fc: Forecast; list: ForecastListQuery }) {
  const rows = forecastTaskList(fc, list);
  const total = rows.reduce((s, r) => s + r.minutes, 0);
  const placedLabel = list.kind === "no-due" ? "Hours" : list.kind === "retainer" ? "In the month" : "week" in list && list.week ? "In the week" : `In ${fc.weekStarts.length} weeks`;
  return (
    <section className={styles.section} aria-labelledby="task-list">
      <div className={f.listHead}>
        <Link href={base} className={f.back}>
          <IconBack size={14} />
          Forecast
        </Link>
        <h2 id="task-list" className={styles.sectionTitle}>
          {listTitle(list, fc)}
        </h2>
        <p className={styles.sectionNote}>
          {plural(rows.length, "task", "tasks")}
          {list.kind === "no-due" ? "" : `, ${h(total)} hours`}
        </p>
      </div>
      {rows.length === 0 ? (
        <EmptyState title="No tasks" description="No open task in the linked Asana projects matches this figure now." />
      ) : (
        <div className={styles.card}>
          <table className={`${styles.table} ${f.taskTable}`}>
            <caption className="visually-hidden">{listTitle(list, fc)}</caption>
            <thead>
              <tr>
                <th className={f.colTask}>Asana task</th>
                <th className={f.colProject}>Client and project</th>
                <th className={f.colPerson}>Assignee</th>
                <th className={f.colDue}>Due</th>
                <th className={`${styles.num} ${f.colHours}`}>Task hours</th>
                <th className={f.colBasis}>Basis</th>
                <th className={`${styles.num} ${f.colHours}`}>{placedLabel}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ task, minutes }) => (
                <TaskRow key={task.gid} task={task} minutes={minutes} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function TaskRow({ task, minutes }: { task: PlacedTask; minutes: number }) {
  const url = task.permalinkUrl && task.permalinkUrl.startsWith("https://app.asana.com/") ? task.permalinkUrl : `https://app.asana.com/0/0/${task.gid}`;
  const history = task.basis === "history_section" || task.basis === "history_project";
  return (
    <tr>
      <td className={f.name}>
        <span className={f.taskCell}>
          <AsanaMark size={14} />
          <span className={f.taskName}>{task.name}</span>
          <Tooltip label="Open in Asana">
            <a className={f.external} href={url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${task.name} in Asana`}>
              <IconOpenExternal size={14} />
            </a>
          </Tooltip>
        </span>
        {task.sectionName ? <span className={f.secondary}>{task.sectionName}</span> : null}
      </td>
      <td className={f.name}>
        {task.clientName}, <span className={styles.faint}>{task.projectName}</span>
      </td>
      <td className={f.name}>{task.assigneeName ?? task.assigneeEmail ?? null}</td>
      <td>{task.dueOn ? dayName(task.dueOn) : null}</td>
      <td className={styles.num}>{task.basis === "none" ? null : h(task.minutes)}</td>
      <td className={history ? styles.faint : undefined}>{BASIS[task.basis]}</td>
      <td className={styles.num}>{minutes > 0 && task.basis !== "none" ? h(minutes) : null}</td>
    </tr>
  );
}
