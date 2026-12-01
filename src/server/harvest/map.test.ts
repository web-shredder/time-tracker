import { describe, expect, it } from "vitest";
import {
  clients,
  projects,
  taskAssignments,
  tasks,
  timeEntries,
  userAssignments,
  users,
} from "../../../tests/fixtures/harvest";
import { fetchAll, harvestCounts } from "./client";
import {
  assignEmails,
  entrySkipReason,
  hoursToMinutes,
  placeholderEmail,
  mapClient,
  mapEntry,
  mapProject,
  mapTask,
  mapTaskAssignment,
  mapUser,
  mapUserAssignment,
  type HarvestProject,
} from "./map";

const base = projects[0];
const variant = (fields: Partial<HarvestProject>): HarvestProject => ({ ...base, ...fields });

describe("hoursToMinutes", () => {
  it("rounds to whole minutes with a minimum of 1", () => {
    expect(hoursToMinutes(0.1)).toBe(6);
    expect(hoursToMinutes(2.25)).toBe(135);
    expect(hoursToMinutes(0.001)).toBe(1);
  });
  it("gives 0 for zero hours", () => {
    expect(hoursToMinutes(0)).toBe(0);
  });
});

describe("mapClient", () => {
  it("maps an active client", () => {
    expect(mapClient(clients[0])).toEqual({ harvest_id: 101, name: "Example Client A", archived_at: null });
  });
  it("sets archived_at on an inactive client", () => {
    expect(mapClient({ ...clients[0], is_active: false }).archived_at).toBe("2025-06-02T15:00:00Z");
  });
});

describe("mapTask", () => {
  it("maps billable default and the add-to-new-projects flag", () => {
    expect(mapTask(tasks[0])).toEqual({
      harvest_id: 201,
      name: "Strategy",
      billable_default: true,
      add_to_new_projects: true,
      archived_at: null,
    });
    expect(mapTask(tasks[2]).billable_default).toBe(false);
  });
});

describe("mapUser", () => {
  it("converts capacity seconds to minutes and rates to cents", () => {
    expect(mapUser(users[1])).toEqual({
      harvest_id: 302,
      email: "blair@example.com",
      name: "Blair Example",
      weekly_capacity_minutes: 1800,
      archived_at: null,
      billable_rate_cents: 12000,
      cost_rate_cents: 4000,
      created_on: "2025-06-01",
    });
  });
  it("archives an inactive user", () => {
    expect(mapUser(users[2]).archived_at).toBe("2025-06-02T15:00:00Z");
  });
});

describe("mapProject", () => {
  it("maps a monthly hours budget to a retainer with monthly minutes", () => {
    const row = mapProject(base);
    expect(row).toMatchObject({
      harvest_id: 401,
      client_harvest_id: 101,
      type: "retainer",
      budget_minutes: null,
      budget_cents: null,
      rate_cents: 15000,
      retainer: { effective_from: "2026-01-01", monthly_minutes: 1200, monthly_fee_cents: null },
    });
  });

  it("maps a monthly money budget to a retainer with a monthly fee and 0 minutes", () => {
    const row = mapProject(variant({ budget_by: "project_cost", budget: null, cost_budget: 4500 }));
    expect(row.type).toBe("retainer");
    expect(row.retainer).toEqual({ effective_from: "2026-01-01", monthly_minutes: 0, monthly_fee_cents: 450000 });
  });

  it("uses the created date for a retainer without a start date", () => {
    expect(mapProject(variant({ starts_on: null })).retainer?.effective_from).toBe("2025-06-01");
  });

  it("starts a retainer without a start date at its first entry when that is earlier than the created date", () => {
    expect(mapProject(variant({ starts_on: null }), "2024-03-05").retainer?.effective_from).toBe("2024-03-05");
    expect(mapProject(variant({ starts_on: null }), "2025-09-01").retainer?.effective_from).toBe("2025-06-01");
  });

  it("keeps the start date of a retainer that has one, even with earlier entries", () => {
    expect(mapProject(base, "2025-01-01").retainer?.effective_from).toBe("2026-01-01");
  });

  it("uses the current budget for the single retainer term (Harvest keeps no budget history)", () => {
    expect(mapProject(variant({ budget: 35 })).retainer?.monthly_minutes).toBe(2100);
  });

  it("maps an archived project with its archive time", () => {
    expect(mapProject(variant({ is_active: false })).archived_at).toBe("2025-06-02T15:00:00Z");
  });

  it("maps a non-billable project to internal", () => {
    const row = mapProject(projects[1]);
    expect(row.type).toBe("internal");
    expect(row.retainer).toBeNull();
  });

  it("maps a non-billable project named for time off to time off", () => {
    expect(mapProject(variant({ name: "Time Off", is_billable: false })).type).toBe("time_off");
    expect(mapProject(variant({ name: "Holiday party", is_billable: false })).type).toBe("internal");
    expect(mapProject(variant({ name: "Leaves Campaign", is_billable: true, budget_is_monthly: false })).type).not.toBe("time_off");
    expect(mapProject(variant({ name: "Internal Operations", is_billable: false })).type).toBe("internal");
  });

  it("maps the project named PTO ONLY to time off", () => {
    expect(mapProject(variant({ name: "PTO ONLY", is_billable: false, budget_is_monthly: false })).type).toBe(
      "time_off",
    );
  });

  it("maps a fixed-fee project with its money budget", () => {
    expect(mapProject(projects[2])).toMatchObject({
      type: "fixed_fee",
      budget_cents: 1000000,
      budget_minutes: null,
      rate_cents: 12500,
      retainer: null,
    });
  });

  it("uses the fee as the budget of a fixed-fee project without a money budget", () => {
    const row = mapProject({ ...projects[2], budget_by: "none", cost_budget: null, fee: 8000 });
    expect(row.budget_cents).toBe(800000);
  });

  it("maps the rest to hourly with an hours budget, dates and archive", () => {
    expect(mapProject(projects[3])).toMatchObject({
      type: "hourly",
      budget_minutes: 3000,
      budget_cents: null,
      starts_on: "2026-02-01",
      ends_on: "2026-06-30",
      archived_at: "2025-06-02T15:00:00Z",
      rate_cents: null,
      retainer: null,
    });
  });

  it("keeps a project rate only when the project bills by project", () => {
    expect(mapProject(variant({ bill_by: "People", hourly_rate: 150 })).rate_cents).toBeNull();
  });
});

describe("assignments", () => {
  it("maps a task assignment", () => {
    expect(mapTaskAssignment(taskAssignments[2])).toEqual({ project_harvest_id: 402, task_harvest_id: 203, billable: false });
  });

  it("maps a user assignment with a per-person rate when the project bills by person", () => {
    expect(mapUserAssignment(userAssignments[6], "People")).toEqual({
      project_harvest_id: 404,
      user_harvest_id: 302,
      is_manager: false,
      rate_cents: 11000,
    });
    expect(mapUserAssignment(userAssignments[6], "Project").rate_cents).toBeNull();
    expect(mapUserAssignment(userAssignments[0], "Project").is_manager).toBe(true);
  });
});

describe("assignEmails", () => {
  it("keeps each person's email", () => {
    expect([...assignEmails(users).values()]).toEqual(["OWNER@example.com", "blair@example.com", "casey@example.com"]);
  });

  it("gives a person with no email a placeholder in the reserved .invalid domain", () => {
    const list = [{ ...users[1], email: "" }];
    expect(assignEmails(list).get(302)).toBe(placeholderEmail(302));
    expect(placeholderEmail(302)).toBe("harvest-user-302@harvest-import.invalid");
  });

  it("gives the email to the active person when two share it, ignoring case, and a placeholder to the other", () => {
    const list = [
      { ...users[2], email: "Blair@example.com" },
      { ...users[1], email: "blair@example.com" },
    ];
    const out = assignEmails(list);
    expect(out.get(302)).toBe("blair@example.com");
    expect(out.get(303)).toBe(placeholderEmail(303));
  });

  it("mapUser stores the assigned email", () => {
    expect(mapUser(users[1], placeholderEmail(302)).email).toBe(placeholderEmail(302));
  });
});

describe("entrySkipReason", () => {
  const e = timeEntries[0];
  it("imports an ordinary entry", () => {
    expect(entrySkipReason(e)).toBeNull();
  });
  it("skips a running timer", () => {
    expect(entrySkipReason({ ...e, is_running: true })).toBe("running_timer");
  });
  it("skips zero hours", () => {
    expect(entrySkipReason({ ...e, hours: 0 })).toBe("zero_hours");
  });
  it("imports an entry over 24 hours and skips one over a week", () => {
    expect(entrySkipReason({ ...e, hours: 35 })).toBeNull();
    expect(entrySkipReason({ ...e, hours: 168 })).toBeNull();
    expect(entrySkipReason({ ...e, hours: 168.5 })).toBe("over_one_week");
  });
  it("imports Harvest-locked and approved entries", () => {
    expect(entrySkipReason({ ...e, is_locked: true, approval_status: "approved" })).toBeNull();
  });
});

describe("mapEntry", () => {
  it("stores Harvest's unrounded hours, not rounded_hours", () => {
    expect(mapEntry({ ...timeEntries[0], hours: 0.12, rounded_hours: 0.25 }).minutes).toBe(7);
  });

  it("keeps the entry's own billable flag when it differs from the task assignment", () => {
    // Task 201 on project 401 is billable in the fixture's task assignments.
    expect(mapEntry({ ...timeEntries[0], billable: false }).billable).toBe(false);
  });

  it("keeps a long note whole", () => {
    expect(mapEntry({ ...timeEntries[0], notes: "x".repeat(5000) }).note).toHaveLength(5000);
  });


  it("maps hours, note, billable and rates", () => {
    expect(mapEntry(timeEntries[2])).toEqual({
      harvest_id: 503,
      user_harvest_id: 302,
      project_harvest_id: 401,
      task_harvest_id: 202,
      entry_date: "2026-02-03",
      minutes: 6,
      note: "Quick edit",
      billable: true,
      billable_rate_cents: 15000,
      cost_rate_cents: 4000,
    });
  });

  it("gives an empty note and 0 billable rate when Harvest has none", () => {
    expect(mapEntry(timeEntries[9]).note).toBe("");
    expect(mapEntry(timeEntries[3]).billable_rate_cents).toBe(0);
  });

  it("gives 0 minutes for a zero-hour entry", () => {
    expect(mapEntry({ ...timeEntries[0], hours: 0 }).minutes).toBe(0);
  });
});

describe("fetchAll", () => {
  const creds = { token: "test-token", accountId: "1" };

  it("asks for 2000 records per page, the most Harvest allows", async () => {
    const urls: string[] = [];
    const fakeFetch = async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ time_entries: [], links: { next: null } }), { status: 200 });
    };
    for await (const x of fetchAll("time_entries", creds, { fetch: fakeFetch })) void x;
    expect(urls).toEqual(["https://api.harvestapp.com/v2/time_entries?per_page=2000"]);
  });

  it("counts expenses, invoices and estimates with GET requests", async () => {
    const calls: { url: string; method?: string }[] = [];
    const fakeFetch = async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method });
      return new Response(JSON.stringify({ total_entries: url.includes("invoices") ? 3 : 0 }), { status: 200 });
    };
    expect(await harvestCounts(creds, { fetch: fakeFetch })).toEqual({ expenses: 0, invoices: 3, estimates: 0 });
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("follows links.next and sends the auth headers", async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const pages: Record<string, unknown> = {
      "https://api.harvestapp.com/v2/clients?per_page=2000": {
        clients: [{ id: 1 }],
        links: { next: "https://api.harvestapp.com/v2/clients?page=2&per_page=2000" },
      },
      "https://api.harvestapp.com/v2/clients?page=2&per_page=2000": { clients: [{ id: 2 }], links: { next: null } },
    };
    const fakeFetch = async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), headers: init?.headers as Record<string, string> });
      return new Response(JSON.stringify(pages[String(url)]), { status: 200 });
    };
    const ids: number[] = [];
    for await (const c of fetchAll<{ id: number }>("clients", creds, { fetch: fakeFetch })) ids.push(c.id);
    expect(ids).toEqual([1, 2]);
    expect(calls[0].headers).toMatchObject({
      Authorization: "Bearer test-token",
      "Harvest-Account-Id": "1",
      "User-Agent": "time-tracker-import",
    });
  });

  it("waits Retry-After seconds on HTTP 429 and retries", async () => {
    let n = 0;
    const waits: number[] = [];
    const fakeFetch = async () => {
      n++;
      if (n === 1) return new Response("", { status: 429, headers: { "Retry-After": "3" } });
      return new Response(JSON.stringify({ tasks: [{ id: 9 }], links: { next: null } }), { status: 200 });
    };
    const out: unknown[] = [];
    for await (const t of fetchAll("tasks", creds, {
      fetch: fakeFetch,
      sleep: async (ms) => {
        waits.push(ms);
      },
    }))
      out.push(t);
    expect(out).toEqual([{ id: 9 }]);
    expect(waits).toEqual([3000]);
  });

  it("throws on other HTTP errors", async () => {
    const fakeFetch = async () => new Response("nope", { status: 401 });
    await expect(async () => {
      for await (const x of fetchAll("users", creds, { fetch: fakeFetch })) void x;
    }).rejects.toThrow(/401/);
  });
});
