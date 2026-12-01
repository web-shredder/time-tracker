import { describe, expect, it } from "vitest";
import { phaseColumns, progressText, type ImportRunRow } from "./progress";

const base: ImportRunRow = { status: "running", dry_run: true, phase_kind: null, phase: null, step: 0, steps: 20, records: null, inserted: null, updated: null, skipped: null };

describe("import progress", () => {
  it("says nothing before the first phase", () => {
    expect(progressText(base)).toBeNull();
    expect(progressText(null)).toBeNull();
  });

  it("names the Harvest list read and its records", () => {
    const row = { ...base, ...phaseColumns({ kind: "read", name: "timeEntries", records: 4210, step: 7, steps: 20 }) } as ImportRunRow;
    expect(progressText(row)).toBe("Step 7 of 20. Read 4,210 time entries from Harvest.");
  });

  it("names the table written and its counts", () => {
    const row = {
      ...base,
      ...phaseColumns({ kind: "write", name: "time_entries", counts: { inserted: 4180, updated: 0, skipped: 30 }, step: 17, steps: 20 }),
    } as ImportRunRow;
    expect(progressText(row)).toBe("Step 17 of 20. Time entries: 4,180 new, 0 updated, 30 skipped.");
  });

  it("says a phase without counts is done", () => {
    const row = { ...base, ...phaseColumns({ kind: "write", name: "reconcile", counts: null, step: 21, steps: 21 }) } as ImportRunRow;
    expect(progressText(row)).toBe("Step 21 of 21. Comparison with Harvest done.");
  });
});
