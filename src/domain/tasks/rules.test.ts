import { describe, expect, it } from "vitest";
import { checkPlan, resolveEntry, type Plan } from "./plan";
import { matchRule, RULES, type RuleId } from "./rules";
import { STANDARD_TASKS } from "./standard";

// Notes are invented; they read like what people write.
const route = (note: string, ids: RuleId[]) => matchRule(note, ids)?.target ?? null;

describe("keyword rules", () => {
  it("every rule targets a standard task", () => {
    const keys = new Set(STANDARD_TASKS.map((t) => t.key));
    for (const rule of Object.values(RULES)) expect(keys.has(rule.target), rule.id).toBe(true);
  });

  it("the first matching rule wins", () => {
    const writingTask: RuleId[] = ["local", "planning", "onPage", "publishing", "technical", "research", "analytics"];
    expect(route("Created content briefs for the March posts", writingTask)).toBe("content-planning");
    expect(route("Slugs, meta and interlinking for this week's drafts", writingTask)).toBe("on-page-optimization");
    expect(route("Published the new blog and requested indexing", writingTask)).toBe("content-writing");
    expect(route("Requested indexing for three updated pages", writingTask)).toBe("technical-seo");
    expect(route("Two GBP posts for the downtown location", writingTask)).toBe("local-listings");
    expect(route("Competitor keyword gaps for the pricing page", writingTask)).toBe("research-and-audits");
    expect(route("Wrapped up the comparison page draft", writingTask)).toBeNull();
  });

  it("matches whole words only", () => {
    expect(route("Metadata review", ["onPage"])).toBeNull();
    expect(route("Updated the meta for the home page", ["onPage"])).toBe("on-page-optimization");
    expect(route("Will follow up tomorrow", ["sick"])).toBeNull();
    expect(route("Out ill", ["sick"])).toBe("sick");
  });

  it("tells rank tracking from tracking setup", () => {
    expect(route("Updated rank tracking with last week's posts", ["analytics"])).toBeNull();
    expect(route("Set up form tracking in Tag Manager", ["analytics"])).toBe("analytics-setup");
  });

  it("finds meetings named the way calendar invites name them", () => {
    expect(route("Example Co <> Agency weekly", ["meeting"])).toBe("client-meetings");
    expect(route("Example Co x Agency kickoff", ["meeting"])).toBe("client-meetings");
    expect(route("Internal sync about the account", ["teamMeeting", "meeting"])).toBe("project-management");
  });

  it("sorts time off by its note", () => {
    const off: RuleId[] = ["holiday", "sick", "otherLeave"];
    expect(route("PTO - Memorial Day", off)).toBe("holiday");
    expect(route("Office closed", off)).toBe("holiday");
    expect(route("At the dentist", off)).toBe("sick");
    expect(route("Jury duty", off)).toBe("other-leave");
    expect(route("PTO", off)).toBeNull();
  });

  it("an empty note matches no rule", () => {
    expect(matchRule("   ", Object.keys(RULES) as RuleId[])).toBeNull();
  });
});

describe("plans", () => {
  const plan: Plan = {
    tasks: {
      "Old writing": { client: "content-writing", internal: "marketing", confidence: "mixed", rules: { client: ["planning"] } },
      "Old admin": { internal: "admin-and-operations", time_off: "vacation", confidence: "mixed", rules: { time_off: ["holiday"] } },
    },
    internalProjects: { Sales: "sales-and-proposals" },
    fallback: { client: "project-management", internal: "admin-and-operations", time_off: "vacation" },
  };

  it("resolves by internal project, then rule, then task, then fallback", () => {
    expect(resolveEntry(plan, { taskName: "Old writing", kind: "internal", projectName: "Sales", note: "" })).toEqual({
      key: "sales-and-proposals",
      via: "project",
    });
    expect(resolveEntry(plan, { taskName: "Old writing", kind: "client", projectName: "P", note: "Two briefs" })).toEqual({
      key: "content-planning",
      via: "rule:planning",
    });
    expect(resolveEntry(plan, { taskName: "Old writing", kind: "client", projectName: "P", note: "Draft" }).key).toBe("content-writing");
    expect(resolveEntry(plan, { taskName: "Old admin", kind: "time_off", projectName: "Off", note: "Thanksgiving" }).key).toBe("holiday");
    expect(resolveEntry(plan, { taskName: "Old admin", kind: "client", projectName: "P", note: "" })).toEqual({
      key: "project-management",
      via: "fallback",
    });
    expect(resolveEntry(plan, { taskName: "Unknown", kind: "time_off", projectName: "Off", note: "" }).key).toBe("vacation");
  });

  it("checkPlan finds keys of the wrong kind and unknown keys", () => {
    expect(checkPlan(plan)).toEqual([]);
    const bad: Plan = {
      ...plan,
      tasks: { X: { client: "marketing", internal: "nope", confidence: "clear", rules: { internal: ["planning"] } } },
    };
    expect(checkPlan(bad)).toEqual([
      'tasks["X"].client: "marketing" is a internal task, not client.',
      'tasks["X"].internal: "nope" is not a standard task.',
      'tasks["X"].rules.internal planning: "content-planning" is a client task, not internal.',
    ]);
  });
});
