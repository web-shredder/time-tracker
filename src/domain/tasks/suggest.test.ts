import { describe, expect, it } from "vitest";
import { STANDARD_TASKS, kindOfGroup, type TaskKind } from "./standard";
import { CONCEPTS, FALLBACK, normalize, suggestTask, type Candidate } from "./suggest";
import { TASK_TEMPLATES, templateByKey } from "./templates";

/** A workspace's standard tasks of one kind for a template, as the database returns them; ids are names. */
function list(template: "search-and-content" | "paid-media", kind: TaskKind): Candidate[] {
  const tasks = kind === "client" ? templateByKey(template)!.tasks : STANDARD_TASKS.filter((t) => kindOfGroup(t.group) === kind);
  return tasks.map((t) => ({ id: t.name, name: t.name, description: t.description }));
}

const seo = (name: string, kind: TaskKind = "client") => suggestTask(name, kind, list("search-and-content", kind))!;
const paid = (name: string, kind: TaskKind = "client") => suggestTask(name, kind, list("paid-media", kind))!;

describe("suggestTask on the Search and content list", () => {
  it("takes a standard task with the same name, ignoring case and punctuation", () => {
    expect(seo("project MANAGEMENT")).toEqual({ id: "Project management", via: "name" });
    expect(seo("On-page optimization")).toEqual({ id: "On-page optimization", via: "name" });
    expect(seo("Research & audits")).toEqual({ id: "Research and audits", via: "name" });
  });

  it("uses concepts, longest phrase first", () => {
    expect(seo("Copywriting")).toMatchObject({ id: "Content writing", via: "synonym", matched: "copywriting" });
    expect(seo("Content Strategy")).toMatchObject({ id: "Content planning", matched: "content strategy" });
    expect(seo("Technical SEO Audit")).toMatchObject({ id: "Technical SEO", matched: "technical seo" });
    expect(seo("Web Design")).toMatchObject({ id: "Website build" });
    expect(seo("GBP management")).toMatchObject({ id: "Local listings" });
    expect(seo("GA4 / GTM")).toMatchObject({ id: "Analytics setup" });
  });

  it("chooses by the kind of project", () => {
    expect(seo("Meetings", "client").id).toBe("Client meetings");
    expect(seo("Meetings", "internal").id).toBe("Internal meetings");
    expect(seo("Admin", "client").id).toBe("Project management");
    expect(seo("Admin", "internal").id).toBe("Admin and operations");
    expect(seo("PTO", "time_off").id).toBe("Vacation");
    expect(seo("Sick Day", "time_off").id).toBe("Sick");
    expect(seo("Business Development", "internal").id).toBe("Sales and proposals");
  });

  it("matches whole words only", () => {
    // "pm" must not match inside "development".
    expect(seo("Development").id).toBe("Website build");
    expect(seo("Reviews").id).toBe("Local listings");
  });

  it("sends paid media work to the nearest task the list has", () => {
    expect(seo("PPC Management").id).toBe("On-page optimization");
    expect(seo("Ad Creative").id).toBe("Content writing");
    expect(seo("Conversion tracking").id).toBe("Analytics setup");
  });

  it("sends publishing and approved fixes to the Implement tasks", () => {
    expect(seo("Content Upload").id).toBe("Content management");
    expect(seo("YouTube").id).toBe("Content management");
    expect(seo("Publishing").id).toBe("Content management");
    expect(seo("Structured data fixes").id).toBe("Technical implementation");
    expect(seo("Technical Implementation").id).toBe("Technical implementation");
    expect(seo("Technical SEO").id).toBe("Technical SEO");
    expect(paid("YouTube Ads").id).toBe("Campaign management");
  });

  it("falls back to similar names, then descriptions, then the broadest task, and says so", () => {
    expect(seo("Client meeting prep")).toMatchObject({ id: "Client meetings" });
    expect(seo("Search Console errors")).toMatchObject({ id: "Technical SEO", via: "description" });
    expect(seo("Miscellaneous")).toEqual({ id: "Project management", via: "fallback" });
    expect(seo("Miscellaneous", "time_off")).toEqual({ id: "Other leave", via: "fallback" });
  });
});

describe("suggestTask on the Paid media list", () => {
  it("maps paid media words", () => {
    expect(paid("PPC").id).toBe("Campaign management");
    expect(paid("Paid Search Management").id).toBe("Campaign management");
    expect(paid("Paid Social").id).toBe("Campaign management");
    expect(paid("Google Ads").id).toBe("Campaign management");
    expect(paid("Meta Ads").id).toBe("Campaign management");
    expect(paid("Bidding & Pacing").id).toBe("Campaign management");
    expect(paid("Creative").id).toBe("Ad creative and copy");
    expect(paid("Ad Copy").id).toBe("Ad creative and copy");
    expect(paid("Shopping Feed").id).toBe("Feeds and catalogs");
    expect(paid("Pixel setup").id).toBe("Tracking setup");
    expect(paid("Conversion Tracking").id).toBe("Tracking setup");
    expect(paid("Media Plan").id).toBe("Media planning");
    expect(paid("Campaign Setup").id).toBe("Campaign build");
    expect(paid("A/B testing").id).toBe("Testing");
    expect(paid("Landing Page Updates").id).toBe("Landing pages");
  });

  it("sends SEO and content work to the nearest task the list has", () => {
    expect(paid("Copywriting").id).toBe("Ad creative and copy");
    expect(paid("SEO").id).toBe("Campaign management");
    expect(paid("Web Development").id).toBe("Landing pages");
    expect(paid("Analytics").id).toBe("Tracking setup");
    expect(paid("Reporting").id).toBe("Reporting and analysis");
  });

  it("keeps internal and time off the same", () => {
    expect(paid("Meetings", "internal").id).toBe("Internal meetings");
    expect(paid("Holiday", "time_off").id).toBe("Holiday");
  });
});

describe("suggestTask on any list", () => {
  it("offers a renamed or added standard task through name similarity", () => {
    const custom: Candidate[] = [
      { id: "a", name: "Paid media buying" },
      { id: "b", name: "Project management" },
    ];
    expect(suggestTask("Media buying for retail", "client", custom)!).toMatchObject({ id: "a" });
    expect(suggestTask("Something else", "client", custom)).toEqual({ id: "b", via: "fallback" });
    expect(suggestTask("Anything", "client", [])).toBeNull();
  });

  it("is deterministic", () => {
    const names = ["Strategy", "Writing", "Admin", "Meetings", "SEO", "Design & Dev", "Reporting", "Training", "PPC"];
    expect(names.map((n) => seo(n))).toEqual(names.map((n) => seo(n)));
    expect(names.map((n) => paid(n))).toEqual(names.map((n) => paid(n)));
  });

  it("names only tasks of the right kind from a known list in each concept", () => {
    const known = new Map<string, TaskKind>();
    for (const t of STANDARD_TASKS) known.set(t.name, kindOfGroup(t.group));
    for (const tpl of TASK_TEMPLATES) for (const t of tpl.tasks) known.set(t.name, "client");
    for (const [key, concept] of Object.entries(CONCEPTS)) {
      for (const p of concept.phrases) expect(normalize(p), `${key}: ${p}`).toBe(p);
      for (const kind of ["client", "internal", "time_off"] as const) {
        for (const name of concept[kind] ?? []) expect(known.get(name), `${key}.${kind}: ${name}`).toBe(kind);
      }
    }
    for (const [kind, names] of Object.entries(FALLBACK)) for (const n of names) expect(known.get(n)).toBe(kind);
  });

  it("each template is a full client work list in the standard groups", () => {
    for (const tpl of TASK_TEMPLATES) {
      expect(tpl.tasks.length).toBeGreaterThan(0);
      for (const t of tpl.tasks) expect(kindOfGroup(t.group)).toBe("client");
      expect(new Set(tpl.tasks.map((t) => t.name)).size).toBe(tpl.tasks.length);
    }
  });
});
