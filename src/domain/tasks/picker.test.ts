import { describe, expect, it } from "vitest";
import { filterTasks, preselectTask, recentTaskIds, sortTasks, type TaskInfo } from "./picker";
import { standardTasksOf, standardSortOrder } from "./standard";

const client: TaskInfo[] = standardTasksOf("client").map((t) => ({
  id: t.key,
  name: t.name,
  description: t.description,
  group: t.group,
  sortOrder: standardSortOrder(t),
}));
const names = (tasks: TaskInfo[]) => tasks.map((t) => t.name);

describe("task picker order", () => {
  it("sorts by group, then sort order", () => {
    const shuffled = [...client].reverse();
    expect(names(sortTasks(shuffled)).slice(0, 4)).toEqual([
      "Account strategy",
      "Research and audits",
      "Content planning",
      "Content writing",
    ]);
  });

  it("puts tasks without a group last, by name", () => {
    const custom = [...client, { id: "x", name: "A custom task", description: null, group: null, sortOrder: null }];
    expect(names(sortTasks(custom)).at(-1)).toBe("A custom task");
  });
});

describe("task picker filter", () => {
  it("two letters list name matches first", () => {
    expect(names(filterTasks(client, "co")).slice(0, 3)).toEqual([
      "Content planning",
      "Content writing",
      "Content management",
    ]);
  });

  it("matches words in the description after names", () => {
    const r = names(filterTasks(client, "redirects"));
    expect(r).toEqual(["Technical SEO", "Technical implementation"]);
    // The "Use ... for" sentence names another task, so it does not count.
    expect(names(filterTasks(client, "meta"))).toEqual(["On-page optimization"]);
  });

  it("needs every query word", () => {
    expect(names(filterTasks(client, "client meet"))[0]).toBe("Client meetings");
    expect(names(filterTasks(client, "slack email"))).toEqual(["Client communication"]);
    expect(filterTasks(client, "zzz")).toEqual([]);
  });

  it("an empty query returns every task in order", () => {
    expect(filterTasks(client, "  ")).toHaveLength(client.length);
  });
});

describe("recent tasks", () => {
  const ids = client.map((t) => t.id);

  it("orders by minutes in the last 30 days, then by last use", () => {
    expect(
      recentTaskIds(ids, [
        { taskId: "content-writing", minutes: 300, lastDate: "2026-11-02" },
        { taskId: "client-meetings", minutes: 120, lastDate: "2026-11-28" },
        { taskId: "project-management", minutes: 120, lastDate: "2026-11-29" },
        { taskId: "technical-seo", minutes: 30, lastDate: "2026-11-30" },
      ]),
    ).toEqual(["content-writing", "project-management", "client-meetings"]);
  });

  it("leaves out tasks the project no longer lists", () => {
    expect(recentTaskIds(ids, [{ taskId: "old-task", minutes: 600, lastDate: "2026-11-30" }])).toEqual([]);
  });

  it("is empty for a short list, where it would repeat every task", () => {
    expect(recentTaskIds(["a", "b", "c", "d"], [{ taskId: "a", minutes: 60, lastDate: "2026-11-30" }])).toEqual([]);
  });
});

describe("preselect", () => {
  it("prefers the remembered task, then the current one, else none", () => {
    expect(preselectTask(["a", "b"], "b", "a")).toBe("b");
    expect(preselectTask(["a", "b"], "z", "a")).toBe("a");
    expect(preselectTask(["a", "b"], null, "z")).toBeNull();
  });
});
