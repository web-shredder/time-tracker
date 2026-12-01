// A standardization plan: where each old task's entries go in the standard list.
//
// The plan file names real tasks and projects, so it stays outside the repository; this module
// only reads it. For each entry the target is, in order:
//   1. the internal project's target, when the entry is on an internal project the plan names
//      (internal projects such as "Sales" or "Training" name the kind of work themselves);
//   2. the first keyword rule of the old task, for that project kind, that matches the note;
//   3. the old task's target for that project kind;
//   4. the plan's fallback for that project kind.
// A target must be a standard task of the same kind as the project, so an entry never lands on a
// task its project's list leaves out.

import { matchRule, RULES, type RuleId } from "./rules";
import { kindOfGroup, STANDARD_TASKS, type StandardTask, type TaskKind } from "./standard";

export type Confidence = "clear" | "judgment" | "mixed";

export type PlanTask = {
  /** Standard task key per project kind. A kind left out uses the plan's fallback. */
  client?: string;
  internal?: string;
  time_off?: string;
  /** Keyword rules per project kind, tried in order before the task's target. */
  rules?: Partial<Record<TaskKind, RuleId[]>>;
  confidence: Confidence;
  /** Why this mapping, for the report. */
  reason?: string;
};

export type Plan = {
  /** Old task name to its mapping. */
  tasks: Record<string, PlanTask>;
  /** Internal project name to the standard task key all its entries take. */
  internalProjects?: Record<string, string>;
  fallback: Record<TaskKind, string>;
  /** Standard tasks to create; defaults to STANDARD_TASKS. */
  standard?: StandardTask[];
};

export type EntryFacts = { taskName: string; kind: TaskKind; projectName: string; note: string };

export type Resolution = { key: string; via: "project" | `rule:${RuleId}` | "task" | "fallback" };

/** Checks every key in the plan names a standard task of the right kind. Returns the problems. */
export function checkPlan(plan: Plan): string[] {
  const standard = plan.standard ?? STANDARD_TASKS;
  const kindOf = new Map(standard.map((t) => [t.key, kindOfGroup(t.group)]));
  const problems: string[] = [];
  const expect = (key: string | undefined, kind: TaskKind, where: string) => {
    if (key === undefined) return;
    const k = kindOf.get(key);
    if (!k) problems.push(`${where}: "${key}" is not a standard task.`);
    else if (k !== kind) problems.push(`${where}: "${key}" is a ${k} task, not ${kind}.`);
  };
  for (const kind of ["client", "internal", "time_off"] as const) expect(plan.fallback[kind], kind, `fallback.${kind}`);
  for (const [name, key] of Object.entries(plan.internalProjects ?? {})) expect(key, "internal", `internalProjects["${name}"]`);
  for (const [name, t] of Object.entries(plan.tasks)) {
    for (const kind of ["client", "internal", "time_off"] as const) {
      expect(t[kind], kind, `tasks["${name}"].${kind}`);
      for (const id of t.rules?.[kind] ?? []) {
        if (!RULES[id]) problems.push(`tasks["${name}"].rules.${kind}: unknown rule "${id}".`);
        else expect(RULES[id].target, kind, `tasks["${name}"].rules.${kind} ${id}`);
      }
    }
  }
  return problems;
}

/** The standard task key one entry goes to, and why. */
export function resolveEntry(plan: Plan, e: EntryFacts): Resolution {
  if (e.kind === "internal") {
    const byProject = plan.internalProjects?.[e.projectName];
    if (byProject) return { key: byProject, via: "project" };
  }
  const t = plan.tasks[e.taskName];
  if (t) {
    const rule = matchRule(e.note, t.rules?.[e.kind] ?? []);
    if (rule) return { key: rule.target, via: `rule:${rule.id}` };
    const key = t[e.kind];
    if (key) return { key, via: "task" };
  }
  return { key: plan.fallback[e.kind], via: "fallback" };
}
