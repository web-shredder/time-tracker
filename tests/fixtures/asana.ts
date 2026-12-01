// A made-up Asana workspace for tests and the local fake API (scripts/fake-asana.ts). Every name
// and email is invented (example.com). Dates are relative to `today`, so the forecast always has
// tasks in the coming weeks.

import { addDays } from "../../src/domain/zoned";

export type FakeTask = {
  gid: string;
  name: string;
  projectGid: string;
  sectionGid: string;
  sectionName: string;
  assignee: { gid: string; name: string; email: string } | null;
  due_on: string | null;
  start_on: string | null;
  completed: boolean;
  completed_at: string | null;
  modified_at: string;
  estimateHours: number | null;
  estimateMinutes: number | null;
};

export type FakeAsana = {
  workspace: { gid: string; name: string };
  me: { gid: string; name: string; email: string };
  users: { gid: string; name: string; email: string }[];
  projects: { gid: string; name: string; archived: boolean }[];
  fields: { gid: string; name: string; resource_subtype: string; format: string }[];
  tasks: FakeTask[];
};

export const HOURS_FIELD_GID = "9001";
export const DURATION_FIELD_GID = "9002";

const SECTIONS = ["To do", "Writing", "Review", "Done"];
const VERBS = ["Draft", "Review", "Publish", "Audit", "Outline", "Update", "Fix", "Plan"];
const THINGS = ["the landing page", "the monthly report", "five blog posts", "the brief", "title tags", "the sitemap", "the FAQ", "internal links"];

/** A small deterministic random number generator. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

export function fakeAsana(input: { today: string; projectNames: string[]; assigneeEmails: string[]; seed?: number }): FakeAsana {
  const r = rng(input.seed ?? 7);
  const users = input.assigneeEmails.map((email, i) => ({ gid: String(5000 + i), name: email.split("@")[0], email }));
  const me = users[0] ?? { gid: "5000", name: "fake", email: "fake@example.com" };
  const projects = input.projectNames.map((name, i) => ({ gid: String(2000 + i), name, archived: false }));
  const tasks: FakeTask[] = [];
  let n = 0;
  for (const p of projects) {
    // 30 tasks per project: 12 completed in the last 90 days (history), 18 open.
    for (let i = 0; i < 30; i++) {
      n++;
      const section = SECTIONS[i % 3 === 0 ? 1 : Math.floor(r() * SECTIONS.length)];
      const completed = i < 12;
      const assignee = r() < 0.15 || users.length === 0 ? null : users[Math.floor(r() * users.length)];
      const dueOffset = completed ? -Math.floor(r() * 80) - 3 : Math.floor(r() * 60) - 5;
      const hasDue = completed || r() > 0.12;
      const due = hasDue ? addDays(input.today, dueOffset) : null;
      const start = due && r() < 0.35 ? addDays(due, -Math.floor(r() * 6) - 1) : null;
      const est = r();
      tasks.push({
        gid: String(100000 + n),
        name: `${VERBS[Math.floor(r() * VERBS.length)]} ${THINGS[Math.floor(r() * THINGS.length)]}`,
        projectGid: p.gid,
        sectionGid: `${p.gid}${SECTIONS.indexOf(section)}`,
        sectionName: section,
        assignee,
        due_on: due,
        start_on: start,
        completed,
        completed_at: completed && due ? `${due}T17:00:00.000Z` : null,
        modified_at: `${addDays(input.today, -Math.floor(r() * 10))}T12:00:00.000Z`,
        estimateHours: !completed && est < 0.55 ? Math.round((1 + r() * 7) * 2) / 2 : null,
        estimateMinutes: !completed && est < 0.3 ? Math.round(30 + r() * 300) : null,
      });
    }
  }
  return {
    workspace: { gid: "1000", name: "Example Agency" },
    me,
    users,
    projects,
    fields: [
      { gid: HOURS_FIELD_GID, name: "Estimated hours", resource_subtype: "number", format: "none" },
      { gid: DURATION_FIELD_GID, name: "Estimated time", resource_subtype: "number", format: "duration" },
      { gid: "9003", name: "Priority", resource_subtype: "enum", format: "none" },
    ],
    tasks,
  };
}

/** A task as GET /tasks returns it with the tracker's opt_fields. */
export function apiTask(t: FakeTask) {
  return {
    gid: t.gid,
    resource_type: "task",
    name: t.name,
    assignee: t.assignee ? { gid: t.assignee.gid, email: t.assignee.email, name: t.assignee.name } : null,
    due_on: t.due_on,
    start_on: t.start_on,
    completed: t.completed,
    completed_at: t.completed_at,
    modified_at: t.modified_at,
    permalink_url: `https://app.asana.com/0/${t.projectGid}/${t.gid}`,
    custom_fields: [
      { gid: HOURS_FIELD_GID, number_value: t.estimateHours },
      { gid: DURATION_FIELD_GID, number_value: t.estimateMinutes },
    ],
    memberships: [{ project: { gid: t.projectGid }, section: { gid: t.sectionGid, name: t.sectionName } }],
  };
}
