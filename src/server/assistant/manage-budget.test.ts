// The Manage agent's project proposals with a total fee or cap, an hours budget and dates.
import { describe, expect, it } from "vitest";
import { describeManage, resolveProject, resolveProjectChange, type ManageLookup } from "../../domain/assistant/manage-resolve";
import { proposeProjectChangeInput, proposeProjectInput } from "../../domain/assistant/manage-schemas";

const ME = "33333333-3333-4333-8333-333333333333";
const CLIENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const HOURLY = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const RETAINER = "ffffffff-ffff-4fff-8fff-ffffffffffff";

const lookup: ManageLookup = {
  role: "owner",
  me: ME,
  clients: [{ id: CLIENT, name: "Example Client A", archived: false, logoUrl: null, activeProjects: 2, archivedWithClient: 0 }],
  projects: [
    { id: HOURLY, name: "Site build", clientId: CLIENT, clientName: "Example Client A", type: "hourly", archived: false, peopleIds: [ME] },
    { id: RETAINER, name: "Search retainer", clientId: CLIENT, clientName: "Example Client A", type: "retainer", archived: false, peopleIds: [ME] },
  ],
  people: [{ id: ME, name: "Example Person", email: "person@example.com", role: "owner", avatarUrl: null }],
};

describe("Manage project proposals with a budget", () => {
  it("takes a fixed fee's total fee, hours budget and dates", () => {
    const input = proposeProjectInput.parse({
      client: CLIENT,
      name: "Launch",
      type: "fixed_fee",
      fee: "$12,000",
      budgetHours: "80",
      startsOn: "2027-01-04",
      endsOn: "2027-03-31",
    });
    const r = resolveProject(input, lookup);
    expect(r.ok && r.value).toMatchObject({ kind: "project", feeCents: 1_200_000, budgetMinutes: 4800, startsOn: "2027-01-04", endsOn: "2027-03-31" });
    if (r.ok) expect(describeManage(r.value)).toBe("fixed fee project Launch for Example Client A, total fee $12,000, hours budget 80 hours");
  });

  it("refuses a fee or hours budget on a retainer, and leaves both empty when not given", () => {
    const retainer = resolveProject(
      proposeProjectInput.parse({ client: CLIENT, type: "retainer", fee: "1000", terms: { monthlyHours: "20", monthlyFee: "3000", startMonth: "2027-01" } }),
      lookup,
    );
    expect(retainer.ok).toBe(false);
    const plain = resolveProject(proposeProjectInput.parse({ client: CLIENT, type: "hourly" }), lookup);
    expect(plain.ok && plain.value).toMatchObject({ feeCents: null, budgetMinutes: null });
  });

  it("changes only the budget fields given on a fixed-fee or hourly project", () => {
    const r = resolveProjectChange(proposeProjectChangeInput.parse({ project: HOURLY, budgetHours: "110", endsOn: "2027-04-15" }), lookup);
    expect(r.ok && r.value).toMatchObject({ kind: "change", budget: { budgetMinutes: 6600, endsOn: "2027-04-15" } });
    expect(r.ok && r.value.kind === "change" && "feeCents" in (r.value.budget ?? {})).toBe(false);
  });

  it("refuses budget changes on a retainer and dates in the wrong order", () => {
    expect(resolveProjectChange(proposeProjectChangeInput.parse({ project: RETAINER, budgetHours: "10" }), lookup).ok).toBe(false);
    expect(resolveProjectChange(proposeProjectChangeInput.parse({ project: HOURLY, startsOn: "2027-05-01", endsOn: "2027-04-01" }), lookup).ok).toBe(false);
  });
});
