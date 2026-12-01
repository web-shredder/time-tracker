import { inflateRawSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeDb, type Row, type TestDb } from "./harness";
import { insertEntry, seedTwoWorkspaces, type Fixture } from "./fixtures";
import { exportFiles, PAGE, type ExportDb } from "@/server/export/workspace";
import { crc32, zipStream } from "@/server/export/zip";

// "Download all data" against a seeded workspace, through the caller's own session (row-level
// security), with more entries than one page.

/** The query-builder subset the export uses, run as SQL on the test database as one person. */
function sessionDb(db: TestDb, userId: string): ExportDb {
  return {
    from(table) {
      return {
        select(columns) {
          const where: string[] = [];
          const params: unknown[] = [];
          const order: string[] = [];
          let limit = "";
          const q = {
            eq(col: string, v: unknown) {
              params.push(v);
              where.push(`"${col}" = $${params.length}`);
              return q;
            },
            in(col: string, vs: unknown[]) {
              params.push(vs);
              where.push(`"${col}"::text = any ($${params.length}::text[])`);
              return q;
            },
            order(col: string) {
              order.push(`"${col}"`);
              return q;
            },
            range(from: number, to: number) {
              limit = ` limit ${to - from + 1} offset ${from}`;
              return q;
            },
            then(resolve: (v: { data: Row[] | null; error: { message: string } | null }) => unknown, reject: (e: unknown) => unknown) {
              const sql = `select ${columns} from public.${table}${where.length ? ` where ${where.join(" and ")}` : ""}${order.length ? ` order by ${order.join(", ")}` : ""}${limit}`;
              return db
                .asUser(userId, (run) => run(sql, params))
                .then((data) => ({ data, error: null }), (e: Error) => ({ data: null, error: { message: e.message } }))
                .then(resolve, reject);
            },
          };
          return q as never;
        },
      };
    },
  };
}

/** Reads the archive's central directory and inflates each file. */
function unzip(bytes: Uint8Array): Map<string, string> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = bytes.length - 22;
  expect(v.getUint32(eocd, true)).toBe(0x06054b50);
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const out = new Map<string, string>();
  for (let i = 0; i < count; i++) {
    expect(v.getUint32(p, true)).toBe(0x02014b50);
    const crc = v.getUint32(p + 16, true);
    const csize = v.getUint32(p + 20, true);
    const nameLen = v.getUint16(p + 28, true);
    const local = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen));
    expect(v.getUint32(local, true)).toBe(0x04034b50);
    expect(v.getUint16(local + 26, true)).toBe(nameLen);
    const start = local + 30 + nameLen + v.getUint16(local + 28, true);
    const raw = inflateRawSync(bytes.subarray(start, start + csize));
    expect(crc32(raw)).toBe(crc);
    out.set(name, new TextDecoder().decode(raw));
    p += 46 + nameLen;
  }
  return out;
}

async function archive(db: TestDb, user: string, ws: string, owner: boolean): Promise<Map<string, string>> {
  const parts: Uint8Array[] = [];
  for await (const part of zipStream(exportFiles({ db: sessionDb(db, user), workspaceId: ws, workspaceName: "Workspace A", owner }))) parts.push(part);
  const all = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of parts) {
    all.set(x, o);
    o += x.length;
  }
  return unzip(all);
}

const rowsOf = (csv: string) => csv.trim().split("\r\n");

describe("data export", () => {
  let db: TestDb;
  let f: Fixture;
  const ENTRIES = PAGE + 7;

  beforeAll(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    const a = f.a;
    await db.sql(
      `insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from) values
         ($1, $2, 'billable', 15000, '2026-01-01'), ($1, $2, 'cost', 6000, '2026-01-01')`,
      [a.workspaceId, a.members.member],
    );
    await db.sql(
      `insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes, note)
       select $1, $2, $3, $4, date '2026-01-01' + (g % 300), 30, case when g = 1 then '=SUM(A1)' else 'work ' || g end
         from generate_series(1, ${ENTRIES - 1}) g`,
      [a.workspaceId, a.members.member, a.openProjectId, a.taskIds[0]],
    );
    await insertEntry(db, { workspaceId: a.workspaceId, memberId: a.members.owner, projectId: a.openProjectId, taskId: a.taskIds[0], date: "2026-02-02" });
  });
  afterAll(async () => {
    await db.close();
  });

  it("gives an owner every entry past one page, cost rates included, with formula-safe cells", async () => {
    const files = await archive(db, f.a.users.owner, f.a.workspaceId, true);
    expect([...files.keys()]).toEqual([
      "clients.csv", "projects.csv", "tasks.csv", "people.csv", "rates.csv", "time_entries.csv",
      "retainer_terms.csv", "contracts.csv", "billings.csv", "teams.csv", "project_groups.csv", "holidays.csv", "README.txt",
    ]);
    const entries = rowsOf(files.get("time_entries.csv")!);
    expect(entries).toHaveLength(ENTRIES + 1);
    expect(entries[0]).toContain("Cost rate");
    expect(entries.some((l) => l.includes("'=SUM(A1)"))).toBe(true);
    expect(entries.filter((l) => l.endsWith(",150.00,60.00"))).toHaveLength(ENTRIES - 1);
    expect(rowsOf(files.get("people.csv")!)).toHaveLength(5);
    expect(rowsOf(files.get("rates.csv")!).some((l) => l.includes("Cost rate"))).toBe(true);
    expect(rowsOf(files.get("clients.csv")!)).toHaveLength(2);
    // Nothing of workspace B.
    expect([...files.values()].join("")).not.toContain("B client");
  });

  it("leaves cost rates out for an admin, even when the caller claims to be an owner", async () => {
    for (const owner of [false, true]) {
      const files = await archive(db, f.a.users.admin, f.a.workspaceId, owner);
      const all = [...files.values()].join("\n");
      expect(rowsOf(files.get("time_entries.csv")!)).toHaveLength(ENTRIES + 1);
      expect(all).not.toContain("60.00");
      expect(rowsOf(files.get("rates.csv")!).some((l) => l.includes("Cost rate"))).toBe(false);
      if (!owner) expect(rowsOf(files.get("time_entries.csv")!)[0]).not.toContain("Cost rate");
    }
  });
});
