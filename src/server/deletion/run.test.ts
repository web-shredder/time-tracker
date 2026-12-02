import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { carryOutAccountDeletion, carryOutWorkspaceDeletion, removeWorkspaceFiles, runDueDeletions, type DeletionDeps, type FileStore } from "./run";

const WS = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

/** A bucket held in memory with objects under two workspaces. */
function memoryStore(paths: string[]) {
  const objects = new Set(paths);
  const listed: string[] = [];
  const store: FileStore = {
    async list(prefix, { limit }) {
      listed.push(prefix);
      const names = [...objects].filter((p) => p.startsWith(`${prefix}/`)).map((p) => p.slice(prefix.length + 1)).slice(0, limit);
      return { data: names.map((name) => ({ name })), error: null };
    },
    async remove(list) {
      for (const p of list) objects.delete(p);
      return { error: null };
    },
  };
  return { store, objects, listed };
}

function fakeService(results: Record<string, unknown>) {
  const calls: [string, unknown][] = [];
  const deleteUser = vi.fn(async () => ({ error: null }));
  const service = {
    rpc: async (fn: string, args: unknown) => {
      calls.push([fn, args]);
      return { data: results[fn] ?? null, error: null };
    },
    auth: { admin: { deleteUser } },
  } as unknown as SupabaseClient;
  return { service, calls, deleteUser };
}

describe("removeWorkspaceFiles", () => {
  it("removes every object under the workspace's folder, past one page, and nothing else", async () => {
    const mine = Array.from({ length: 230 }, (_, i) => `${WS}/${String(i).padStart(8, "0")}-0000-4000-8000-000000000000.png`);
    const { store, objects, listed } = memoryStore([...mine, `${OTHER}/aaaaaaaa-0000-4000-8000-000000000000.png`]);
    expect(await removeWorkspaceFiles(WS, store)).toBe(230);
    expect([...objects]).toEqual([`${OTHER}/aaaaaaaa-0000-4000-8000-000000000000.png`]);
    expect(new Set(listed)).toEqual(new Set([WS]));
  });

  it("refuses anything but a workspace id as the prefix", async () => {
    const { store } = memoryStore([]);
    await expect(removeWorkspaceFiles("", store)).rejects.toThrow();
    await expect(removeWorkspaceFiles("../x", store)).rejects.toThrow();
  });
});

describe("carrying out deletions", () => {
  it("revokes calendar tokens and removes files before deleting the rows", async () => {
    const order: string[] = [];
    const { service, calls } = fakeService({ workspace_calendar_members: [{ member_id: "m1" }], execute_workspace_deletion: { entries: 3 } });
    const { store } = memoryStore([`${WS}/aaaaaaaa-0000-4000-8000-000000000000.png`]);
    const files: FileStore = {
      list: (p, o) => store.list(p, o),
      remove: async (p) => {
        order.push("files");
        return store.remove(p);
      },
    };
    const deps: DeletionDeps = {
      service,
      files,
      revokeCalendars: async (ids) => {
        order.push(`revoke:${ids.join(",")}`);
      },
    };
    await carryOutWorkspaceDeletion(deps, WS);
    order.push(...calls.filter(([fn]) => fn === "execute_workspace_deletion").map(() => "rows"));
    expect(order).toEqual(["revoke:m1", "files", "rows"]);
  });

  it("deletes the auth user after the database part of an account deletion", async () => {
    const { service, calls, deleteUser } = fakeService({
      account_deletion_targets: { workspace_ids: [WS], member_ids: ["m1", "m2"] },
      execute_account_deletion: { workspaces_deleted: 1 },
    });
    const revoked: string[][] = [];
    const { store, objects } = memoryStore([`${WS}/aaaaaaaa-0000-4000-8000-000000000000.png`]);
    await carryOutAccountDeletion({ service, files: store, revokeCalendars: async (ids) => void revoked.push(ids) }, "user-1");
    expect(revoked).toEqual([["m1", "m2"]]);
    expect(objects.size).toBe(0);
    expect(calls.map(([fn]) => fn)).toEqual(["account_deletion_targets", "execute_account_deletion"]);
    expect(deleteUser).toHaveBeenCalledWith("user-1");
  });

  it("keeps going when one deletion fails", async () => {
    const service = {
      rpc: async (fn: string, args: { ws?: string }) => {
        if (fn === "due_workspace_deletions") return { data: [{ id: WS }, { id: OTHER }], error: null };
        if (fn === "due_account_deletions") return { data: [], error: null };
        if (fn === "execute_workspace_deletion" && args.ws === WS) return { data: null, error: { message: "boom" } };
        return { data: [], error: null };
      },
    } as unknown as SupabaseClient;
    const runs = await runDueDeletions({ service, files: memoryStore([]).store, revokeCalendars: async () => {} });
    expect(runs.map((r) => r.ok)).toEqual([false, true]);
  });
});

describe("receipts", () => {
  it("removes the workspace's receipts with its logos when a receipts store is given", async () => {
    const { service } = fakeService({ workspace_calendar_members: [], execute_workspace_deletion: { entries: 0 } });
    const logos = memoryStore([`${WS}/aaaaaaaa-0000-4000-8000-000000000001.png`]);
    const receipts = memoryStore([`${WS}/aaaaaaaa-0000-4000-8000-000000000002.pdf`, `${OTHER}/aaaaaaaa-0000-4000-8000-000000000003.jpg`]);
    await carryOutWorkspaceDeletion({ service, files: logos.store, receipts: receipts.store, revokeCalendars: async () => {} }, WS);
    expect([...logos.objects]).toEqual([]);
    expect([...receipts.objects]).toEqual([`${OTHER}/aaaaaaaa-0000-4000-8000-000000000003.jpg`]);
  });
});
