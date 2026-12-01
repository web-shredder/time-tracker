import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeDb, type TestDb } from "./harness";

const USER_A = "00000000-0000-0000-0000-000000000001";
const USER_B = "00000000-0000-0000-0000-000000000002";

describe("database test harness", () => {
  let db: TestDb;

  beforeAll(async () => {
    db = await makeDb();
  });

  afterAll(async () => {
    await db.close();
  });

  it("runs asUser as the authenticated role with the user's id", async () => {
    const rows = await db.asUser(USER_A, (sql) =>
      sql("select auth.uid() as id, current_user as role"),
    );
    expect(rows).toEqual([{ id: USER_A, role: "authenticated" }]);
  });

  it("exposes request.jwt.claims as jsonb inside asUser", async () => {
    const rows = await db.asUser(USER_B, (sql) =>
      sql(
        "select current_setting('request.jwt.claims', true)::jsonb ->> 'sub' as sub",
      ),
    );
    expect(rows).toEqual([{ sub: USER_B }]);
  });

  it("restores the superuser role after asUser", async () => {
    const rows = await db.sql(
      "select current_user as role, auth.uid() as id",
    );
    expect(rows[0].role).not.toBe("authenticated");
    expect(rows[0].id).toBeNull();
  });

  it("creates the Supabase roles, and authenticated cannot bypass RLS", async () => {
    const rows = await db.sql(
      `select rolname, rolsuper, rolbypassrls from pg_roles
       where rolname in ('anon', 'authenticated', 'service_role')
       order by rolname`,
    );
    expect(rows.map((r) => r.rolname)).toEqual([
      "anon",
      "authenticated",
      "service_role",
    ]);
    const auth = rows.find((r) => r.rolname === "authenticated")!;
    expect(auth.rolsuper).toBe(false);
    expect(auth.rolbypassrls).toBe(false);
  });

  it("enforces row-level security for authenticated users", async () => {
    await db.sql(`
      create table public.rls_probe (
        id uuid primary key default gen_random_uuid(),
        owner uuid not null references auth.users(id),
        label text not null
      );
      alter table public.rls_probe enable row level security;
      create policy rls_probe_owner on public.rls_probe
        for select using (owner = auth.uid());
      grant select on public.rls_probe to authenticated;
    `);
    await db.sql(
      "insert into auth.users (id, email) values ($1, 'a@example.com'), ($2, 'b@example.com')",
      [USER_A, USER_B],
    );
    await db.sql(
      "insert into public.rls_probe (owner, label) values ($1, 'a1'), ($1, 'a2'), ($2, 'b1')",
      [USER_A, USER_B],
    );

    const seenByA = await db.asUser(USER_A, (sql) =>
      sql("select label from public.rls_probe order by label"),
    );
    expect(seenByA.map((r) => r.label)).toEqual(["a1", "a2"]);

    const seenByB = await db.asUser(USER_B, (sql) =>
      sql("select label from public.rls_probe order by label"),
    );
    expect(seenByB.map((r) => r.label)).toEqual(["b1"]);

    const seenBySuperuser = await db.sql(
      "select label from public.rls_probe order by label",
    );
    expect(seenBySuperuser.map((r) => r.label)).toEqual(["a1", "a2", "b1"]);
  });

  it("refuses writes that have no policy, even with table grants", async () => {
    // Default privileges grant insert on new tables; RLS still refuses it.
    await expect(
      db.asUser(USER_A, (sql) =>
        sql("insert into public.rls_probe (owner, label) values ($1, 'x')", [
          USER_A,
        ]),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("gives authenticated default privileges on new public tables", async () => {
    await db.sql("create table public.grant_probe (n int)");
    const rows = await db.sql(
      `select privilege_type from information_schema.role_table_grants
       where grantee = 'authenticated' and table_name = 'grant_probe'
       order by privilege_type`,
    );
    expect(rows.map((r) => r.privilege_type)).toEqual([
      "DELETE",
      "INSERT",
      "SELECT",
      "UPDATE",
    ]);
    await db.asUser(USER_A, (sql) =>
      sql("insert into public.grant_probe values (1)"),
    );
  });

  it("supports enums, triggers and security definer functions", async () => {
    await db.sql(`
      create type public.probe_kind as enum ('one', 'two');
      create table public.trigger_probe (
        kind public.probe_kind not null,
        touched_by text
      );
      create function public.stamp_probe() returns trigger
        language plpgsql security definer set search_path = public as $$
      begin
        new.touched_by := current_user;
        return new;
      end $$;
      create trigger trigger_probe_stamp before insert on public.trigger_probe
        for each row execute function public.stamp_probe();
    `);
    await db.asUser(USER_A, (sql) =>
      sql("insert into public.trigger_probe (kind) values ('two')"),
    );
    const rows = await db.sql("select kind, touched_by from public.trigger_probe");
    expect(rows).toHaveLength(1);
    expect(rows[0].kind).toBe("two");
    // Security definer runs as the function owner, not as authenticated.
    expect(rows[0].touched_by).not.toBe("authenticated");
    await expect(
      db.sql("insert into public.trigger_probe (kind) values ('three')"),
    ).rejects.toThrow(/invalid input value for enum/);
  });

  it("provides citext with case-insensitive comparison", async () => {
    const rows = await db.sql(
      "select 'Tyler@Example.com'::citext = 'tyler@example.com'::citext as same",
    );
    expect(rows).toEqual([{ same: true }]);
  });

  it("rolls back asUser work when fn throws", async () => {
    await expect(
      db.asUser(USER_A, async (sql) => {
        await sql("insert into public.grant_probe values (99)");
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    const rows = await db.sql("select n from public.grant_probe where n = 99");
    expect(rows).toEqual([]);
  });
});
