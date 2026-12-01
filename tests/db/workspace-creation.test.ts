import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeDb, type TestDb } from "./harness";

const A = "00000000-0000-0000-0000-0000000000a1";
const B = "00000000-0000-0000-0000-0000000000b1";

describe("who may create a workspace", () => {
  let db: TestDb;
  beforeAll(async () => {
    db = await makeDb();
    await db.sql(
      "insert into auth.users (id, email, email_confirmed_at) values ($1, 'ann@example.com', now()), ($2, 'bo@example.com', now())",
      [A, B],
    );
  });
  afterAll(async () => {
    await db.close();
  });

  it("lets anyone create a workspace while creation is open", async () => {
    const rows = await db.asUser(A, (sql) => sql("select public.create_workspace('Open one', 'open-one') as id"));
    expect(rows[0].id).toBeTruthy();
  });

  it("refuses an unlisted person once creation is by invitation, and allows a listed one", async () => {
    await db.sql("update app.install_settings set workspace_creation = 'invite'");
    await db.sql("insert into app.workspace_creators (email) values ('ANN@example.com')");
    await expect(
      db.asUser(B, (sql) => sql("select public.create_workspace('Nope', 'nope-one') as id")),
    ).rejects.toThrow(/by invitation/);
    const rows = await db.asUser(A, (sql) => sql("select public.create_workspace('Listed', 'listed-one') as id"));
    expect(rows[0].id).toBeTruthy();
  });

  it("does not let a signed-in person call the inner function or read the lists", async () => {
    await expect(db.asUser(B, (sql) => sql("select app.create_workspace('Inner', 'inner-one')"))).rejects.toThrow();
    await expect(db.asUser(B, (sql) => sql("select * from app.workspace_creators"))).rejects.toThrow();
    await expect(db.asUser(B, (sql) => sql("update app.install_settings set workspace_creation = 'open'"))).rejects.toThrow();
  });
});
