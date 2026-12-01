import { describe, expect, it } from "vitest";
import { suggestLinks } from "./suggest";
import { noteForTask, sortPickerTasks, stripTaskUrl, taskGidFromUrl, toCachedTask, type PickerAsanaTask } from "./tasks";

describe("taskGidFromUrl", () => {
  it("reads the classic and the newer task URLs, inside a note too", () => {
    expect(taskGidFromUrl("https://app.asana.com/0/1201/1205")).toBe("1205");
    expect(taskGidFromUrl("https://app.asana.com/0/1201/1205/f")).toBe("1205");
    expect(taskGidFromUrl("see https://app.asana.com/1/99/project/1201/task/1206?focus=true please")).toBe("1206");
    expect(taskGidFromUrl("https://app.asana.com/1/99/task/1207")).toBe("1207");
  });
  it("refuses other hosts and URLs without a task", () => {
    expect(taskGidFromUrl("https://app.asana.com.example.com/0/1/2")).toBeNull();
    expect(taskGidFromUrl("http://app.asana.com/0/1/2")).toBeNull();
    expect(taskGidFromUrl("https://app.asana.com/0/1201/list")).toBeNull();
    expect(taskGidFromUrl("no link")).toBeNull();
  });
  it("strips the URL from a note", () => {
    expect(stripTaskUrl("Draft https://app.asana.com/0/1/2 now")).toBe("Draft now");
  });
});

describe("toCachedTask", () => {
  const api = {
    gid: "301",
    name: "  Write the brief  ",
    assignee: { gid: "9", email: "Casey@Example.com", name: "Casey" },
    due_on: "2026-12-09",
    start_on: "bad",
    custom_fields: [{ gid: "77", number_value: 2.5 }],
    memberships: [
      { project: { gid: "1" }, section: { gid: "11", name: "Other" } },
      { project: { gid: "2" }, section: { gid: "22", name: "Writing" } },
    ],
    permalink_url: "https://app.asana.com/0/2/301",
  };
  it("reads hours or minutes from the estimate field and the section of this project", () => {
    const t = toCachedTask(api, "2", { gid: "77", unit: "hours" })!;
    expect(t).toMatchObject({ name: "Write the brief", assigneeEmail: "casey@example.com", estimateMinutes: 150, sectionName: "Writing", startOn: null });
    expect(toCachedTask(api, "2", { gid: "77", unit: "minutes" })!.estimateMinutes).toBe(3);
    expect(toCachedTask(api, "2", null)!.estimateMinutes).toBeNull();
  });
  it("nulls dates before 2000, more than five years ahead, or not real", () => {
    const now = new Date("2026-12-01T00:00:00Z");
    const t = toCachedTask({ ...api, start_on: "1900-01-01", due_on: "9999-12-31" }, "2", null, now)!;
    expect([t.startOn, t.dueOn]).toEqual([null, null]);
    expect(toCachedTask({ ...api, due_on: "2031-12-01" }, "2", null, now)!.dueOn).toBe("2031-12-01");
    expect(toCachedTask({ ...api, due_on: "2031-12-02" }, "2", null, now)!.dueOn).toBeNull();
    expect(toCachedTask({ ...api, due_on: "2026-02-30" }, "2", null, now)!.dueOn).toBeNull();
  });
  it("drops a permalink to another host and a task without a gid", () => {
    expect(toCachedTask({ ...api, permalink_url: "https://evil.example.com/" }, "2", null)!.permalinkUrl).toBeNull();
    expect(toCachedTask({ ...api, gid: "x" }, "2", null)).toBeNull();
  });
});

describe("picker order and notes", () => {
  const t = (gid: string, extra: Partial<PickerAsanaTask>): PickerAsanaTask => ({ gid, name: gid, sectionName: null, dueOn: null, assigneeEmail: null, completed: false, permalinkUrl: null, ...extra });
  it("puts the person's open tasks first, by due date, then others, then completed", () => {
    const sorted = sortPickerTasks(
      [t("done", { completed: true, assigneeEmail: "me@example.com" }), t("other-soon", { dueOn: "2026-12-02" }), t("mine-late", { assigneeEmail: "ME@example.com", dueOn: "2026-12-20" }), t("mine-none", { assigneeEmail: "me@example.com" }), t("mine-soon", { assigneeEmail: "me@example.com", dueOn: "2026-12-03" })],
      "me@example.com",
    );
    expect(sorted.map((x) => x.gid)).toEqual(["mine-soon", "mine-late", "mine-none", "other-soon", "done"]);
  });
  it("fills an empty note with the task name and never replaces a typed note", () => {
    expect(noteForTask("", "Write the brief")).toBe("Write the brief");
    expect(noteForTask("  ", "Write the brief")).toBe("Write the brief");
    expect(noteForTask("Call notes", "Write the brief")).toBe("Call notes");
  });
});

describe("suggestLinks", () => {
  const projects = [
    { id: "a1", name: "Retainer", clientName: "Example Client A" },
    { id: "b1", name: "Website rebuild", clientName: "Example Client B" },
    { id: "c1", name: "Retainer", clientName: "Example Client C" },
    { id: "d1", name: "Retainer", clientName: "Example Client D" },
  ];
  const asana = [
    { gid: "1", name: "Example Client A - SEO retainer" },
    { gid: "2", name: "Website rebuild (Example Client B)" },
    { gid: "3", name: "Retainer template" },
    { gid: "4", name: "Example Client C content" },
    { gid: "5", name: "Example Client C retainer" },
  ];
  it("matches the client name and the project name, prefers both, and suggests each board once", () => {
    const s = suggestLinks(projects, asana);
    const by = Object.fromEntries(s.map((x) => [x.projectId, [x.asanaProjectGid, x.reason]]));
    expect(by.a1).toEqual(["1", "client_and_project"]);
    expect(by.b1).toEqual(["2", "client_and_project"]);
    expect(by.c1).toEqual(["5", "client_and_project"]);
    // A generic name alone ("Retainer template") is not a match.
    expect(by.d1).toBeUndefined();
  });
});
