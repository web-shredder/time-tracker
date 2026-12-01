import { describe, expect, it } from "vitest";
import { MAX_BATCH, parseBody, resolveItem, type Lookup } from "./api";
import { formatTokens, pricesFromAssistantTable, usageCostCents } from "./prices";

const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";
const T1 = "33333333-3333-4333-8333-333333333333";
const lookup: Lookup = {
  projects: [
    { id: P1, name: "Retainer", clientName: "Example Client A", tasks: [{ id: T1, name: "Content writing" }] },
    { id: P2, name: "Retainer", clientName: "Example Client B", tasks: [{ id: T1, name: "Content writing" }] },
  ],
  members: [{ id: "m1", email: "casey@example.com" }],
};
const base = { client: "example client a", project: "retainer", task: "Content Writing", model: "claude-sonnet-5.5", input_tokens: 1000, output_tokens: 200 };

describe("parseBody", () => {
  it("accepts one object, an array, or entries", () => {
    expect(parseBody(base)).toEqual({ ok: true, items: [base] });
    expect(parseBody([base, base])).toMatchObject({ ok: true });
    expect(parseBody({ entries: [base] })).toMatchObject({ ok: true });
  });
  it("refuses an empty batch, a batch over the limit, and non-objects", () => {
    expect(parseBody([])).toEqual({ ok: false, error: "Send at least one entry." });
    const over = parseBody(Array.from({ length: MAX_BATCH + 1 }, () => base));
    expect(over).toEqual({ ok: false, error: "Send at most 500 entries per request. This request has 501." });
    expect(parseBody([1])).toEqual({ ok: false, error: "Each entry must be a JSON object." });
    expect(parseBody("x")).toMatchObject({ ok: false });
  });
});

describe("resolveItem", () => {
  const ok = (item: object) => resolveItem(item, lookup, "2026-12-01");
  it("resolves exact client, project and task names without case, and defaults the date and requests", () => {
    expect(ok(base)).toEqual({
      ok: true,
      row: expect.objectContaining({ project_id: P1, task_id: T1, entry_date: "2026-12-01", requests: 1, cached_input_tokens: 0, member_id: null, external_id: null }),
    });
    expect(ok({ ...base, person_email: "CASEY@example.com", date: "2026-11-30", external_id: "run-1" })).toMatchObject({
      ok: true,
      row: { member_id: "m1", entry_date: "2026-11-30", external_id: "run-1" },
    });
  });
  it("names what is wrong with a bad project, task, person or count", () => {
    expect(ok({ ...base, client: "Nobody" })).toEqual({ ok: false, error: 'No client named "Nobody" has an active project you can post to.' });
    expect(ok({ ...base, project: "Website" })).toEqual({ ok: false, error: 'Client "example client a" has no project named "Website". Its projects: "Retainer".' });
    expect(ok({ ...base, task: "Design" })).toEqual({ ok: false, error: 'Project "Retainer" has no task named "Design". Its tasks: "Content writing".' });
    expect(ok({ ...base, person_email: "x@example.com" })).toEqual({ ok: false, error: 'No person with the email "x@example.com" in this workspace.' });
    expect(ok({ ...base, input_tokens: -1 })).toMatchObject({ ok: false, error: expect.stringContaining("input_tokens") });
    expect(ok({ ...base, input_tokens: 0, output_tokens: 0 })).toMatchObject({ ok: false, error: expect.stringContaining("at least one token") });
    expect(ok({ ...base, date: "2026-02-30" })).toEqual({ ok: false, error: "date must be a real date written YYYY-MM-DD." });
    expect(ok({ ...base, model: "" })).toMatchObject({ ok: false });
    expect(ok({ project_id: "nope", task: "x", model: "m", input_tokens: 1 })).toEqual({ ok: false, error: "project_id is not a project id." });
    expect(ok({ client: "Example Client A", model: "m" })).toEqual({ ok: false, error: "Name the project with project_id, or with client and project." });
  });
});

describe("usage money", () => {
  it("prices input, output and cached input per million tokens", () => {
    // 1,000,000 x 300 + 100,000 x 1500 + 200,000 x 30, per million = 300 + 150 + 6.
    expect(usageCostCents({ inputTokens: 1_000_000, outputTokens: 100_000, cachedInputTokens: 200_000 }, { inputPerMillionCents: 300, outputPerMillionCents: 1500, cachedInputPerMillionCents: 30 })).toBe(456);
    expect(usageCostCents({ inputTokens: 5, outputTokens: 5, cachedInputTokens: 5 }, null)).toBe(0);
  });
  it("turns the assistant's dollar table into cents per million with the provider", () => {
    expect(pricesFromAssistantTable({ "anthropic/claude-sonnet-5.5": { input: 2, output: 10, cachedInput: 0.1 } })).toEqual([
      { model: "claude-sonnet-5.5", provider: "anthropic", inputPerMillionCents: 200, outputPerMillionCents: 1000, cachedInputPerMillionCents: 10 },
    ]);
  });
  it("writes token counts short", () => {
    expect([950, 12_400, 3_100_000, 1_200_000_000, 125_000].map(formatTokens)).toEqual(["950", "12.4K", "3.1M", "1.2B", "125K"]);
  });
});
