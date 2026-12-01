import { describe, expect, it } from "vitest";
import { todayIn } from "../week";
import { resolveDay } from "./dates";
import { resolveChange, resolveCopy, resolveEntries, resolveMinutes, resolveProject, resolveTimeOff, type ResolveEnv, type ResolveProject } from "./resolve";
import {
  proposeChangeInput,
  proposeCopyInput,
  proposeDeleteInput,
  proposeEntriesInput,
  proposeTimeOffInput,
  startTimerInput,
} from "./schemas";

const project = (id: string, name: string, clientName: string, type = "retainer", tasks = [{ id: `${id}-t1`, name: "Strategy" }, { id: `${id}-t2`, name: "Reporting" }]): ResolveProject => ({
  id,
  name,
  clientName,
  color: 1,
  clientLogoUrl: null,
  type,
  tasks,
});

const projects = [
  project("p1", "Search retainer", "Acme"),
  project("p2", "Search retainer", "Birch"),
  project("p3", "Site build", "Acme", "hourly"),
  project("p4", "Time off", "Example Agency", "time_off", [{ id: "p4-t1", name: "Vacation" }]),
];

const env = (today: string, more: Partial<ResolveEnv> = {}): ResolveEnv => ({
  projects,
  today,
  weekStartsOn: 1,
  notesRequired: true,
  ...more,
});

describe("dates the person names", () => {
  // Monday 2026-11-30
  const today = "2026-11-30";
  it.each([
    ["today", "2026-11-30"],
    ["yesterday", "2026-11-29"],
    ["tomorrow", "2026-12-01"],
    ["3 days ago", "2026-11-27"],
    ["last friday", "2026-11-27"],
    ["Last Monday", "2026-11-23"],
    ["next monday", "2026-12-07"],
    ["friday", "2026-12-04"],
    ["2026-10-02", "2026-10-02"],
  ])("%s is %s", (phrase, date) => {
    expect(resolveDay(phrase, today, 1)).toBe(date);
  });

  it("returns null for words that name no day", () => {
    expect(resolveDay("soon", today, 1)).toBeNull();
    expect(resolveDay("2026-02-30", today, 1)).toBeNull();
  });

  it("takes today from the workspace's time zone around midnight", () => {
    // 05:30 UTC on Tuesday December 1 is still Monday November 30 in Chicago, and Tuesday in Berlin.
    const now = new Date("2026-12-01T05:30:00Z");
    const chicago = todayIn("America/Chicago", now);
    const berlin = todayIn("Europe/Berlin", now);
    expect(chicago).toBe("2026-11-30");
    expect(berlin).toBe("2026-12-01");

    const input = proposeEntriesInput.parse({
      entries: [{ date: "yesterday", project: "Acme Search retainer", task: "Strategy", duration: "2 hours", note: "x" }],
    });
    const a = resolveEntries(input, env(chicago));
    const b = resolveEntries(input, env(berlin));
    expect(a.ok && a.value.kind === "create" ? a.value.rows[0].date : null).toBe("2026-11-29");
    expect(b.ok && b.value.kind === "create" ? b.value.rows[0].date : null).toBe("2026-11-30");
  });
});

describe("proposals", () => {
  it('turns "2 hours on Acme Search retainer yesterday" into one exact row', () => {
    const input = proposeEntriesInput.parse({
      entries: [{ date: "yesterday", project: "Acme Search retainer", task: "strategy", duration: "2 hours", note: "keyword review" }],
    });
    const r = resolveEntries(input, env("2026-11-30"));
    expect(r).toEqual({
      ok: true,
      value: {
        kind: "create",
        timeOff: false,
        rows: [
          {
            date: "2026-11-29",
            projectId: "p1",
            projectName: "Search retainer",
            clientName: "Acme",
            clientLogoUrl: null,
            color: 1,
            taskId: "p1-t1",
            taskName: "Strategy",
            minutes: 120,
            note: "keyword review",
          },
        ],
      },
    });
  });

  it("asks about an unknown project instead of guessing", () => {
    const input = proposeEntriesInput.parse({ entries: [{ date: "today", project: "Zebra launch", task: "Strategy", duration: "1", note: "x" }] });
    const r = resolveEntries(input, env("2026-11-30"));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.clarify.question).toContain('No project you can log to is named "Zebra launch"');
    expect(r.clarify.options).toContain("Acme / Site build");
  });

  it("asks which project when a name matches more than one", () => {
    const r = resolveProject("Search retainer", projects);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.clarify.options).toEqual(["Acme / Search retainer", "Birch / Search retainer"]);
  });

  it("asks which task when the project has several and none was named", () => {
    const input = proposeEntriesInput.parse({ entries: [{ date: "today", project: "p3", task: "Design", duration: "1:30", note: "x" }] });
    const r = resolveEntries(input, env("2026-11-30"));
    expect(!r.ok && r.clarify.options).toEqual(["Strategy", "Reporting"]);
  });

  it("asks for a note when the workspace requires one", () => {
    const input = proposeEntriesInput.parse({ entries: [{ date: "today", project: "p3", task: "Strategy", duration: "45m" }] });
    const r = resolveEntries(input, env("2026-11-30"));
    expect(!r.ok && r.clarify.question).toContain("requires a note");
    expect(resolveEntries(input, env("2026-11-30", { notesRequired: false })).ok).toBe(true);
  });

  it.each([
    ["1:30", 90],
    ["1.5", 90],
    ["2h", 120],
    ["45m", 45],
    ["45 minutes", 45],
    ["2 hours 15 minutes", 135],
  ])("reads the duration %s as %i minutes", (text, minutes) => {
    expect(resolveMinutes(text)).toEqual({ ok: true, value: minutes });
  });

  it("refuses a duration over a day", () => {
    expect(resolveMinutes("25h").ok).toBe(false);
  });

  it("puts time off on the time off project, one row per date", () => {
    const input = proposeTimeOffInput.parse({ dates: ["tomorrow", "2026-12-02"], duration: "8:00" });
    const r = resolveTimeOff(input, env("2026-11-30"));
    expect(r.ok && r.value.kind === "create" && r.value.timeOff).toBe(true);
    if (!r.ok || r.value.kind !== "create") return;
    expect(r.value.rows.map((x) => [x.date, x.projectId, x.taskId, x.minutes])).toEqual([
      ["2026-12-01", "p4", "p4-t1", 480],
      ["2026-12-02", "p4", "p4-t1", 480],
    ]);
  });

  it("offers the time off tasks as choices to remember, and uses the remembered choice after", () => {
    const many = [
      ...projects.filter((p) => p.type !== "time_off"),
      project("p6", "Time off", "Example Agency", "time_off", [
        { id: "p6-t1", name: "Admin" },
        { id: "p6-t2", name: "Design" },
        { id: "p6-t3", name: "Meetings" },
      ]),
    ];
    const input = proposeTimeOffInput.parse({ dates: ["2026-11-27"], duration: "8:00" });
    const first = resolveTimeOff(input, env("2026-11-30", { projects: many }));
    expect(first.ok ? null : first.clarify).toEqual({
      kind: "clarify",
      question: "Which time off task?",
      options: ["Admin", "Design", "Meetings"],
      remember: "timeOffTask:p6",
    });
    const again = resolveTimeOff(input, env("2026-11-30", { projects: many, remembered: { "timeOffTask:p6": "Meetings" } }));
    expect(again.ok && again.value.kind === "create" ? again.value.rows.map((r) => r.taskId) : null).toEqual(["p6-t3"]);
    // A task the person names wins over the remembered one.
    const named = resolveTimeOff({ ...input, task: "Design" }, env("2026-11-30", { projects: many, remembered: { "timeOffTask:p6": "Meetings" } }));
    expect(named.ok && named.value.kind === "create" ? named.value.rows[0].taskId : null).toBe("p6-t2");
  });

  it("asks which time off project when there are several", () => {
    const two = [...projects, project("p5", "Parental leave", "Example Agency", "time_off", [{ id: "p5-t1", name: "Leave" }])];
    const r = resolveTimeOff(proposeTimeOffInput.parse({ dates: ["today"], duration: "8" }), env("2026-11-30", { projects: two }));
    expect(!r.ok && r.clarify.options).toEqual(["Example Agency / Time off", "Example Agency / Parental leave"]);
  });

  it("shows a change as before and after, and asks when nothing changes", () => {
    const entry = { id: "e1", memberId: "m", projectId: "p3", taskId: "p3-t1", entryDate: "2026-11-27", minutes: 60, note: "draft" };
    const r = resolveChange(proposeChangeInput.parse({ entryId: "00000000-0000-4000-8000-000000000001", duration: "1:30" }), entry, env("2026-11-30"));
    expect(r.ok && r.value.kind === "change" ? [r.value.before.minutes, r.value.after.minutes] : null).toEqual([60, 90]);
    const same = resolveChange(proposeChangeInput.parse({ entryId: "00000000-0000-4000-8000-000000000001", duration: "1:00" }), entry, env("2026-11-30"));
    expect(same.ok).toBe(false);
    expect(resolveChange(proposeChangeInput.parse({ entryId: "00000000-0000-4000-8000-000000000001" }), null, env("2026-11-30")).ok).toBe(false);
  });

  it("copies a whole week onto the week that holds the target day", () => {
    const r = resolveCopy(proposeCopyInput.parse({ span: "week", from: "last monday", to: "today" }), env("2026-11-30"));
    expect(r.ok && r.value.kind === "copy" ? [r.value.fromDates[0], r.value.fromDates[6], r.value.toDates[0]] : null).toEqual([
      "2026-11-23",
      "2026-11-29",
      "2026-11-30",
    ]);
  });
});

describe("write tool input validation", () => {
  it("refuses a proposal with no entries or too many", () => {
    expect(proposeEntriesInput.safeParse({ entries: [] }).success).toBe(false);
    const one = { date: "today", project: "p1", task: "t", duration: "1" };
    expect(proposeEntriesInput.safeParse({ entries: Array(21).fill(one) }).success).toBe(false);
  });

  it("refuses a missing duration and an over-long note", () => {
    expect(proposeEntriesInput.safeParse({ entries: [{ date: "today", project: "p1", task: "t" }] }).success).toBe(false);
    expect(
      proposeEntriesInput.safeParse({ entries: [{ date: "today", project: "p1", task: "t", duration: "1", note: "x".repeat(2001) }] }).success,
    ).toBe(false);
  });

  it("takes entry ids only as uuids", () => {
    expect(proposeDeleteInput.safeParse({ entryIds: ["1; drop table"] }).success).toBe(false);
    expect(proposeChangeInput.safeParse({ entryId: "abc" }).success).toBe(false);
  });

  it("takes no member or workspace id on any write tool", () => {
    for (const schema of [proposeEntriesInput, proposeChangeInput, proposeDeleteInput, proposeTimeOffInput, proposeCopyInput, startTimerInput]) {
      const keys = JSON.stringify(schema.shape);
      expect(keys).not.toMatch(/member|workspace/i);
    }
  });

  it("refuses a copy span other than day or week", () => {
    expect(proposeCopyInput.safeParse({ span: "month", from: "today", to: "tomorrow" }).success).toBe(false);
  });
});
