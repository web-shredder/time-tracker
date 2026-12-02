import { describe, expect, it } from "vitest";
import { buildForecast, forecastTaskList, median, placementDays, taskMinutes, type ForecastTask, type HistoryTask } from "./forecast";

// Hand-computed examples. Today is Tuesday, December 1, 2026; weeks start on Monday, so the first
// week is November 30. December 25, 2026 (a Friday) is a holiday.
const today = "2026-12-01";
const holidays = ["2026-12-25"];

const task = (t: Partial<ForecastTask> & { gid: string }): ForecastTask => ({
  name: `Task ${t.gid}`,
  permalinkUrl: null,
  projectId: "p1",
  projectName: "Retainer",
  projectType: "retainer",
  clientId: "c1",
  clientName: "Example Client A",
  sectionName: null,
  assigneeEmail: null,
  assigneeName: null,
  dueOn: null,
  startOn: null,
  estimateMinutes: null,
  ...t,
});

// Project p1: five completed tasks in Writing (60, 120, 180, 240, 600) and two in Design (100, 300).
const history: HistoryTask[] = [
  ...[60, 120, 180, 240, 600].map((m) => ({ projectId: "p1", sectionName: "Writing", loggedMinutes: m })),
  ...[100, 300].map((m) => ({ projectId: "p1", sectionName: "Design", loggedMinutes: m })),
  { projectId: "p1", sectionName: "Design", loggedMinutes: 0 },
];

describe("taskMinutes", () => {
  it("uses the estimate, then the section median with five tasks, then the project median", () => {
    expect(taskMinutes({ projectId: "p1", sectionName: "Writing", estimateMinutes: 90 }, history)).toEqual({ minutes: 90, basis: "estimate" });
    // Writing: 60 120 [180] 240 600.
    expect(taskMinutes({ projectId: "p1", sectionName: "writing ", estimateMinutes: null }, history)).toEqual({ minutes: 180, basis: "history_section" });
    // Design has 2 tasks with time, so the project: 60 100 120 [180] 240 300 600 (the 0 is left out).
    expect(taskMinutes({ projectId: "p1", sectionName: "Design", estimateMinutes: null }, history)).toEqual({ minutes: 180, basis: "history_project" });
    expect(taskMinutes({ projectId: "p2", sectionName: null, estimateMinutes: null }, history)).toEqual({ minutes: 0, basis: "none" });
  });

  it("takes the mean of the middle two for an even count", () => {
    expect(median([100, 300])).toBe(200);
    expect(median([])).toBeNull();
  });
});

describe("placementDays", () => {
  const h = new Set(holidays);
  it("spreads from start to due over working days, skipping weekends and holidays", () => {
    expect(placementDays({ startOn: "2026-12-21", dueOn: "2026-12-28" }, today, h)).toEqual([
      "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-28",
    ]);
  });
  it("moves past days to today and puts a weekend due date on that day", () => {
    expect(placementDays({ startOn: null, dueOn: "2026-11-20" }, today, h)).toEqual(["2026-12-01"]);
    expect(placementDays({ startOn: "2026-11-25", dueOn: "2026-12-02" }, today, h)).toEqual(["2026-12-01", "2026-12-02"]);
    expect(placementDays({ startOn: null, dueOn: "2026-12-05" }, today, h)).toEqual(["2026-12-05"]);
    expect(placementDays({ startOn: null, dueOn: null }, today, h)).toEqual([]);
  });
});

describe("extreme dates", () => {
  it("handles a start in 1900 and a due date in 9999 in milliseconds", () => {
    const t0 = performance.now();
    const f = buildForecast({
      today,
      weekStartsOn: 1,
      holidays,
      tasks: [
        task({ gid: "far", estimateMinutes: 600, startOn: "1900-01-01", dueOn: "9999-12-31" }),
        task({ gid: "old", estimateMinutes: 60, startOn: "1900-01-01", dueOn: "1900-01-02" }),
      ],
      history: [],
      people: [],
      retainers: [],
    });
    expect(performance.now() - t0).toBeLessThan(200);
    // "far": the start moves to today; its 600 minutes spread over millions of working days, so
    // the horizon holds a tiny share. "old" is overdue: all 60 minutes today.
    const far = f.tasks.find((x) => x.gid === "far")!;
    expect(Object.values(far.byWeek).reduce((a, b) => a + b, 0)).toBeLessThan(1);
    expect(f.tasks.find((x) => x.gid === "old")!.byWeek["2026-11-30"]).toBe(60);
  });
});

describe("buildForecast", () => {
  const tasks = [
    // 600 minutes over Tue to Fri of the first week: 150 a day, all in the week of November 30.
    task({ gid: "1", projectId: "p2", projectName: "Website", projectType: "hourly", clientId: "c2", clientName: "Example Client B", estimateMinutes: 600, startOn: "2026-12-01", dueOn: "2026-12-04", assigneeEmail: "Casey@example.com" }),
    // Writing median 180 on Wednesday, December 9.
    task({ gid: "2", sectionName: "Writing", dueOn: "2026-12-09", assigneeEmail: "casey@example.com" }),
    // Project median 180, overdue, so today; no assignee.
    task({ gid: "3", sectionName: "Design", dueOn: "2026-11-20" }),
    // 480 over five working days (the 25th is a holiday): 96 a day; 384 in the week of the 21st, 96 in the week of the 28th.
    task({ gid: "4", estimateMinutes: 480, startOn: "2026-12-21", dueOn: "2026-12-28", assigneeEmail: "casey@example.com" }),
    // No due date: not placed.
    task({ gid: "5", estimateMinutes: 120, assigneeEmail: "casey@example.com" }),
    // Due after the horizon (8 weeks end on January 24, 2027): counted nowhere.
    task({ gid: "6", estimateMinutes: 300, dueOn: "2027-02-01", assigneeEmail: "someone@elsewhere.example.com" }),
  ];
  const f = buildForecast({
    today,
    weekStartsOn: 1,
    holidays,
    tasks,
    history,
    people: [{ memberId: "m1", name: "Casey Example", email: "casey@example.com", availableByWeek: { "2026-11-30": 480, "2026-12-07": 2400 } }],
    retainers: [
      { projectId: "p1", projectName: "Retainer", clientId: "c1", clientName: "Example Client A", remainingMinutes: 300 },
      { projectId: "p9", projectName: "Quiet", clientId: "c9", clientName: "Example Client C", remainingMinutes: 600 },
    ],
  });

  it("covers eight weeks from the current week", () => {
    expect(f.weekStarts[0]).toBe("2026-11-30");
    expect(f.weekStarts).toHaveLength(8);
    expect(f.horizonEnd).toBe("2027-01-24");
  });

  it("places each person's expected minutes by week beside their available minutes", () => {
    const casey = f.people[0];
    const week = (w: string) => casey.weeks.find((c) => c.weekStart === w)!;
    expect(week("2026-11-30")).toEqual({ weekStart: "2026-11-30", expected: 600, available: 480, difference: -120 });
    expect(week("2026-12-07")).toEqual({ weekStart: "2026-12-07", expected: 180, available: 2400, difference: 2220 });
    expect(week("2026-12-21").expected).toBeCloseTo(384);
    expect(week("2026-12-28").expected).toBeCloseTo(96);
    expect(week("2026-12-21").available).toBeNull();
    expect(casey.expected).toBeCloseTo(1260);
  });

  it("leads with the person over their available hours, and the retainer over its remaining hours", () => {
    expect(f.needs.overloads).toEqual([{ memberId: "m1", name: "Casey Example", weekStart: "2026-11-30", expected: 600, available: 480, over: 120 }]);
    // p1 this month: 180 (task 2) + 180 (task 3) + 480 (task 4, all of it in December) = 840 against 300.
    expect(f.retainers).toHaveLength(1);
    expect(f.retainers[0].expected).toBeCloseTo(840);
    expect(f.retainers[0].difference).toBeCloseTo(-540);
    expect(f.needs.retainersOver.map((r) => r.projectId)).toEqual(["p1"]);
  });

  it("compares a project's expected hours in the horizon with the hours left in its budget", () => {
    const withProjects = buildForecast({
      today,
      weekStartsOn: 1,
      holidays,
      tasks,
      history,
      people: [],
      retainers: [],
      projects: [
        { projectId: "p1", projectName: "Website", clientId: "c1", clientName: "Example Client A", remainingMinutes: 600 },
        { projectId: "p9", projectName: "Quiet", clientId: "c9", clientName: "Example Client C", remainingMinutes: 600 },
      ],
    });
    // p1 in the eight weeks: 180 + 180 + 480 = 840 against 600 left: 240 over. p9 has no tasks and is left out.
    expect(withProjects.projects.map((r) => r.projectId)).toEqual(["p1"]);
    expect(withProjects.projects[0].expected).toBeCloseTo(840);
    expect(withProjects.projects[0].difference).toBeCloseTo(-240);
    expect(withProjects.needs.projectsOver.map((r) => r.projectId)).toEqual(["p1"]);
    expect(forecastTaskList(withProjects, { kind: "project", projectId: "p1" }).reduce((n, r) => n + r.minutes, 0)).toBeCloseTo(840);
  });

  it("counts tasks with no assignee, no due date and no estimate", () => {
    expect(f.needs.noAssignee.map((t) => t.gid)).toEqual(["3"]);
    expect(f.needs.unknownAssignee.map((t) => t.gid)).toEqual(["6"]);
    expect(f.needs.noDueDate.map((t) => t.gid)).toEqual(["5"]);
    expect(f.needs.noEstimate.map((t) => t.gid)).toEqual(["2", "3"]);
    expect(f.unassigned.weeks[0].expected).toBe(180);
  });

  it("totals the placed minutes by basis, per client by week", () => {
    expect(f.totals.fromEstimate).toBeCloseTo(600 + 480);
    expect(f.totals.fromHistory).toBeCloseTo(360);
    expect(f.totals.placedTasks).toBe(4);
    expect(f.clients.map((c) => [c.clientName, Math.round(c.expected)])).toEqual([
      ["Example Client A", 840],
      ["Example Client B", 600],
    ]);
  });

  it("lists the tasks behind a figure with the minutes each adds to it", () => {
    const week = forecastTaskList(f, { kind: "person", memberId: "m1", week: "2026-11-30" });
    expect(week.map((r) => [r.task.gid, r.minutes])).toEqual([["1", 600]]);
    const retainer = forecastTaskList(f, { kind: "retainer", projectId: "p1" });
    expect(retainer.map((r) => r.task.gid)).toEqual(["3", "2", "4"]);
    expect(retainer.reduce((s, r) => s + r.minutes, 0)).toBeCloseTo(840);
    expect(forecastTaskList(f, { kind: "no-due" }).map((r) => [r.task.gid, r.minutes])).toEqual([["5", 120]]);
  });
});
