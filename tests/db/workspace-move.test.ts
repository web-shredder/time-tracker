import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeDb, type TestDb } from './harness';
import { seedTwoWorkspaces } from './fixtures';

describe('rows cannot move between workspaces', () => {
  let db: TestDb;
  let f: Awaited<ReturnType<typeof seedTwoWorkspaces>>;

  beforeAll(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
  });
  afterAll(async () => {
    await db.close();
  });

  it('refuses a member row moved to another workspace, even as superuser', async () => {
    await expect(
      db.sql('update public.members set workspace_id = $1 where id = $2', [
        f.b.workspaceId,
        f.a.members.member,
      ]),
    ).rejects.toThrow(/cannot move to another workspace/);
  });

  it('refuses a client row moved to another workspace', async () => {
    await expect(
      db.sql('update public.clients set workspace_id = $1 where id = $2', [
        f.b.workspaceId,
        f.a.clientId,
      ]),
    ).rejects.toThrow();
  });

  it('still allows an update that keeps the workspace', async () => {
    await db.sql('update public.clients set name = $1 where id = $2', ['Renamed', f.a.clientId]);
    const rows = await db.sql('select name from public.clients where id = $1', [f.a.clientId]);
    expect(rows[0].name).toBe('Renamed');
  });
});
