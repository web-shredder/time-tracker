import { describe, expect, it } from "vitest";
import { rankProjects, type RankProject } from "./rank";

const projects: RankProject[] = [
  { id: "a-ret", name: "Retainer", clientName: "Example Client A", clientDomain: "client-a.example", recentRank: null },
  { id: "a-web", name: "Website", clientName: "Example Client A", clientDomain: "client-a.example", recentRank: 2 },
  { id: "b-ret", name: "Retainer", clientName: "Acme", clientDomain: "www.acme.example", recentRank: null },
  { id: "int", name: "Meetings", clientName: "Example Agency - Internal", clientDomain: null, recentRank: 0 },
  { id: "c", name: "Search", clientName: "Bo", clientDomain: null, recentRank: 1 },
];

describe("rankProjects", () => {
  it("puts the client whose website domain an attendee uses first, as a strong match", () => {
    const r = rankProjects({ title: "Weekly sync", attendeeDomains: ["mail.acme.example"] }, projects);
    expect(r.ids[0]).toBe("b-ret");
    expect(r.strong).toBe("b-ret");
  });

  it("treats the client name as a whole word in the title as a strong match", () => {
    const r = rankProjects({ title: "Acme kickoff", attendeeDomains: [] }, projects);
    expect(r.strong).toBe("b-ret");
    expect(rankProjects({ title: "Acmecorp kickoff", attendeeDomains: [] }, projects).strong).toBeNull();
  });

  it("uses the project name and then recency to choose among a client's projects", () => {
    const r = rankProjects({ title: "Example Client A website review", attendeeDomains: [] }, projects);
    expect(r.ids.slice(0, 2)).toEqual(["a-web", "a-ret"]);
    expect(r.strong).toBe("a-web");
    // No project name in the title: the recent project wins the tie.
    expect(rankProjects({ title: "Example Client A sync", attendeeDomains: [] }, projects).strong).toBe("a-web");
  });

  it("leaves nothing selected for a weak match, ranking recent projects first", () => {
    const r = rankProjects({ title: "Planning", attendeeDomains: ["gmail.com"] }, projects);
    expect(r.strong).toBeNull();
    expect(r.ids.slice(0, 3)).toEqual(["int", "c", "a-web"]);
  });

  it("does not match client names shorter than three letters", () => {
    expect(rankProjects({ title: "Bo sync", attendeeDomains: [] }, projects).strong).toBeNull();
  });

  it("never selects when two clients match equally", () => {
    const r = rankProjects({ title: "Acme and Example Client A", attendeeDomains: [] }, projects);
    expect(r.strong).toBeNull();
  });

  it("does not point a client's signals at its internal or time off projects", () => {
    const withInternal: RankProject[] = [
      { id: "c-int", name: "Business development", clientName: "Example Client C", clientDomain: "client-c.example", recentRank: 0, clientWork: false },
      { id: "c-ret", name: "Content program", clientName: "Example Client C", clientDomain: "client-c.example", recentRank: null },
    ];
    const r = rankProjects({ title: "Example Client C planning", attendeeDomains: ["client-c.example"] }, withInternal);
    expect(r.strong).toBe("c-ret");
    expect(r.ids[0]).toBe("c-ret");
  });

  it("lists every project once", () => {
    const r = rankProjects({ title: "x", attendeeDomains: [] }, projects);
    expect([...r.ids].sort()).toEqual(projects.map((p) => p.id).sort());
  });
});
