import { describe, expect, it } from "vitest";
import { applyProposal } from "../../app/w/[slug]/assistant/apply";
import { resolveEntries, type ResolveEnv } from "./resolve";
import { proposeEntriesInput } from "./schemas";

const env: ResolveEnv = {
  projects: [{ id: "p1", name: "Search retainer", clientName: "Acme", color: 1, clientLogoUrl: null, type: "retainer", tasks: [{ id: "t1", name: "Strategy" }] }],
  today: "2026-12-01",
  weekStartsOn: 1,
  notesRequired: true,
};

describe("an Asana task on a proposed entry", () => {
  it("fills an empty note with the task name, keeps a typed note, and sends the gid on confirm", async () => {
    const input = proposeEntriesInput.parse({
      entries: [
        { date: "today", project: "Acme Search retainer", task: "Strategy", duration: "1h", asana_task: { gid: "1205", name: "Write the brief" } },
        { date: "today", project: "Acme Search retainer", task: "Strategy", duration: "1h", note: "Call notes", asana_task: { gid: "1206", name: "Review" } },
      ],
    });
    const r = resolveEntries(input, env);
    if (!r.ok || r.value.kind !== "create") throw new Error("not resolved");
    expect(r.value.rows.map((x) => [x.note, x.asana?.gid])).toEqual([
      ["Write the brief", "1205"],
      ["Call notes", "1206"],
    ]);
    const saved: unknown[] = [];
    await applyProposal(r.value, "m1", {
      save: async (i) => {
        saved.push(i);
        return { ok: true, entry: { id: "e", memberId: "m1", projectId: "p1", taskId: "t1", entryDate: "2026-12-01", minutes: 60, note: "", start: null, end: null } };
      },
      remove: async () => ({ ok: true }),
      copy: async () => ({ ok: true, entries: [], copied: 0, skipped: 0 }),
      logCalendar: async () => ({ ok: false, error: "unused" }),
    });
    expect(saved.map((s) => (s as { asanaTaskGid?: string }).asanaTaskGid)).toEqual(["1205", "1206"]);
  });

  it("refuses an Asana gid that is not digits", () => {
    expect(() => proposeEntriesInput.parse({ entries: [{ date: "today", project: "x", task: "y", duration: "1h", asana_task: { gid: "abc", name: "n" } }] })).toThrow();
  });
});

describe("an Asana task on an existing entry", () => {
  it("is shown before and after a change, also when the project changes", async () => {
    const { resolveChange } = await import("./resolve");
    const { proposeChangeInput } = await import("./schemas");
    const entry = { id: "00000000-0000-4000-8000-000000000001", memberId: "m1", projectId: "p1", taskId: "t1", entryDate: "2026-12-01", minutes: 60, note: "x", asana: { gid: "1205", name: "Write the brief" } };
    const r = resolveChange(proposeChangeInput.parse({ entryId: entry.id, duration: "1:30" }), entry, env);
    if (!r.ok || r.value.kind !== "change") throw new Error("not resolved");
    expect([r.value.before.asana?.name, r.value.after.asana?.name]).toEqual(["Write the brief", "Write the brief"]);
    const moved = resolveChange(proposeChangeInput.parse({ entryId: entry.id, project: "Acme Search retainer", task: "Strategy", note: "y" }), entry, env);
    if (!moved.ok || moved.value.kind !== "change") throw new Error("not resolved");
    expect(moved.value.after.asana?.gid).toBe("1205");
  });
});
