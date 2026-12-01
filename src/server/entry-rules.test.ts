import { describe, expect, it } from "vitest";
import { friendlyDbError, validateEntryInput } from "./entry-rules";

const ID = "4f2a8c1e-3b7d-4e9a-a1c2-0d5e6f7a8b9c";
const base = { memberId: ID, projectId: ID, taskId: ID, entryDate: "2026-11-30", minutes: 90, note: "Work" };

describe("validateEntryInput", () => {
  it("accepts a plain untimed entry and trims the note", () => {
    const r = validateEntryInput({ ...base, note: "  Work  " }, true);
    expect(r).toEqual({ ok: true, entry: { ...base, id: undefined, startsAt: null, endsAt: null } });
  });

  it.each([0, -1, 1441, 1.5, Number.NaN])("refuses %s minutes", (minutes) => {
    expect(validateEntryInput({ ...base, minutes }, false).ok).toBe(false);
  });

  it("accepts over 24 hours only with the long-entry limit the caller checked", () => {
    expect(validateEntryInput({ ...base, minutes: 1800 }, false)).toEqual({
      ok: false,
      error: "Enter a duration from 0:01 to 24:00.",
    });
    expect(validateEntryInput({ ...base, minutes: 1800 }, false, 10080).ok).toBe(true);
    expect(validateEntryInput({ ...base, minutes: 10081 }, false, 10080)).toEqual({
      ok: false,
      error: "Enter a duration from 0:01 to 168:00.",
    });
  });

  it("refuses a date that does not exist", () => {
    expect(validateEntryInput({ ...base, entryDate: "2026-02-30" }, false)).toEqual({
      ok: false,
      error: "Enter a real date.",
    });
  });

  it("requires a note only when the workspace does", () => {
    expect(validateEntryInput({ ...base, note: " " }, true).ok).toBe(false);
    expect(validateEntryInput({ ...base, note: "" }, false).ok).toBe(true);
  });

  it("requires minutes to equal the start-to-end difference", () => {
    const timed = { ...base, startsAt: "2026-11-30T15:00:00.000Z", endsAt: "2026-11-30T16:30:00.000Z" };
    expect(validateEntryInput(timed, true).ok).toBe(true);
    expect(validateEntryInput({ ...timed, minutes: 60 }, true)).toEqual({
      ok: false,
      error: "The duration must match the start and end times.",
    });
  });

  it("refuses a start without an end", () => {
    expect(validateEntryInput({ ...base, startsAt: "2026-11-30T15:00:00.000Z" }, true).ok).toBe(false);
  });

  it("refuses ids that are not uuids", () => {
    expect(validateEntryInput({ ...base, projectId: "x" }, true)).toEqual({ ok: false, error: "Choose a project." });
  });
});

describe("friendlyDbError", () => {
  it("names a closed month", () => {
    expect(friendlyDbError({ message: "month_locked", code: "P0001" }, "x")).toBe("This month is closed.");
  });

  it("names an archived project", () => {
    expect(friendlyDbError({ message: "project_archived", code: "P0001" }, "x")).toBe(
      "This project is archived. Choose another project.",
    );
  });

  it("names a row-level security refusal", () => {
    expect(
      friendlyDbError({ message: 'new row violates row-level security policy for table "time_entries"', code: "42501" }, "x"),
    ).toBe("You do not have access to that project.");
  });

  it("falls back for anything else", () => {
    expect(friendlyDbError({ message: "boom" }, "Try again.")).toBe("Try again.");
  });
});
