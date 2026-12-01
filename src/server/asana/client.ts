// Read-only Asana API client. Only GET requests, only to https://app.asana.com/api/1.0/ (the base
// URL in Asana's API reference, checked 2026-12-01).
//
// ASANA_API_BASE_URL points the client at another server with the same API, such as the local
// fake in scripts/fake-asana.ts for tests and development. A production build refuses it unless
// ASANA_API_ALLOW_CUSTOM=1, so a stray variable cannot send a real token elsewhere.
//
// Rate limits (Asana's docs): 150 requests a minute per token on free domains and 1,500 on paid
// ones, at most 50 GET requests in flight, and a 429 with Retry-After (seconds) from every limiter.
// The client sends one request at a time per call, waits Retry-After on 429 (never retrying early)
// and gives up after maxRetries 429s in a row. The token never appears in an error message.

import { TASK_OPT_FIELDS, type ApiTask } from "@/domain/asana/tasks";

export const ASANA_API_URL = "https://app.asana.com/api/1.0/";

export type AsanaFetchOptions = {
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  sleep?: (ms: number) => Promise<void>;
  /** Gives up after this many 429 responses in a row. */
  maxRetries?: number;
  /** The longest single wait for Retry-After, in seconds. */
  maxWaitSeconds?: number;
  env?: Record<string, string | undefined>;
};

/** The API base URL, ending in a slash. */
export function asanaBaseUrl(env: Record<string, string | undefined> = process.env): string {
  const custom = env.ASANA_API_BASE_URL?.trim();
  if (!custom) return ASANA_API_URL;
  if (env.NODE_ENV === "production" && env.ASANA_API_ALLOW_CUSTOM !== "1") {
    throw new Error("ASANA_API_BASE_URL is set in a production build without ASANA_API_ALLOW_CUSTOM=1.");
  }
  const url = new URL(custom);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("ASANA_API_BASE_URL must be an http or https URL.");
  return url.toString().endsWith("/") ? url.toString() : `${url.toString()}/`;
}

export class AsanaHttpError extends Error {
  constructor(
    readonly path: string,
    readonly status: number,
  ) {
    super(`Asana ${path.split("?")[0]} answered ${status}`);
  }
}

/** A sentence for the person from an error the client threw. */
export function asanaErrorMessage(error: unknown): string {
  if (error instanceof AsanaHttpError) {
    if (error.status === 401) return "Asana refused the token. Paste a new personal access token.";
    if (error.status === 403) return "The token has no access to this in Asana.";
    if (error.status === 404) return "Asana did not find it. It may be deleted or private.";
    if (error.status === 429) return "Asana is limiting requests. Try again in a minute.";
    return "Asana did not answer. Try again in a minute.";
  }
  return "Asana could not be reached. Try again in a minute.";
}

type Page<T> = { data?: T[]; next_page?: { offset?: string | null } | null };

async function request<T>(path: string, token: string, options: AsanaFetchOptions): Promise<T> {
  const doFetch = options.fetch ?? ((url: string, init?: RequestInit) => fetch(url, init));
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const maxRetries = options.maxRetries ?? 5;
  const maxWait = options.maxWaitSeconds ?? 60;
  const base = asanaBaseUrl(options.env);
  let retries = 0;
  for (;;) {
    const res = await doFetch(`${base}${path}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      cache: "no-store",
    });
    if (res.status === 429) {
      if (++retries > maxRetries) throw new AsanaHttpError(path, 429);
      const seconds = Number(res.headers.get("Retry-After"));
      await sleep(Math.min(Number.isFinite(seconds) && seconds > 0 ? seconds : 10, maxWait) * 1000);
      continue;
    }
    if (!res.ok) throw new AsanaHttpError(path, res.status);
    return (await res.json()) as T;
  }
}

/** Every item of a list endpoint, 100 a page, following next_page.offset. Stops at maxItems. */
export async function listAll<T>(path: string, token: string, options: AsanaFetchOptions = {}, maxItems = 20_000): Promise<T[]> {
  const out: T[] = [];
  let offset: string | null = null;
  do {
    const sep = path.includes("?") ? "&" : "?";
    const page: Page<T> = await request<Page<T>>(`${path}${sep}limit=100${offset ? `&offset=${encodeURIComponent(offset)}` : ""}`, token, options);
    out.push(...(page.data ?? []));
    offset = page.next_page?.offset ?? null;
  } while (offset && out.length < maxItems);
  return out;
}

export type AsanaMe = { gid: string; name: string; email: string | null; workspaces: { gid: string; name: string }[] };

/** The token's user and workspaces: the check before a token is saved. */
export async function getMe(token: string, options: AsanaFetchOptions = {}): Promise<AsanaMe> {
  const body = await request<{ data?: { gid?: string; name?: string; email?: string; workspaces?: { gid?: string; name?: string }[] } }>(
    "users/me?opt_fields=name,email,workspaces.name",
    token,
    options,
  );
  const d = body.data ?? {};
  return {
    gid: String(d.gid ?? ""),
    name: String(d.name ?? ""),
    email: typeof d.email === "string" ? d.email : null,
    workspaces: (d.workspaces ?? []).filter((w) => w?.gid).map((w) => ({ gid: String(w.gid), name: String(w.name ?? "") })),
  };
}

/** The workspaces the token can read (GET /workspaces). */
export async function listWorkspaces(token: string, options: AsanaFetchOptions = {}): Promise<{ gid: string; name: string }[]> {
  const rows = await listAll<{ gid?: string; name?: string }>("workspaces?opt_fields=name", token, options);
  return rows.filter((w) => w.gid).map((w) => ({ gid: String(w.gid), name: String(w.name ?? "") }));
}

export type AsanaProject = { gid: string; name: string; archived: boolean; permalinkUrl: string | null };

/** The workspace's projects that are not archived. */
export async function listProjects(token: string, workspaceGid: string, options: AsanaFetchOptions = {}): Promise<AsanaProject[]> {
  const rows = await listAll<{ gid?: string; name?: string; archived?: boolean; permalink_url?: string }>(
    `projects?workspace=${encodeURIComponent(workspaceGid)}&archived=false&opt_fields=name,archived,permalink_url`,
    token,
    options,
  );
  return rows
    .filter((p) => p.gid)
    .map((p) => ({ gid: String(p.gid), name: String(p.name ?? "").slice(0, 500), archived: p.archived === true, permalinkUrl: p.permalink_url ?? null }));
}

export type AsanaNumberField = { gid: string; name: string; format: string | null };

/** The workspace's number custom fields, for the estimate field picker. */
export async function listNumberFields(token: string, workspaceGid: string, options: AsanaFetchOptions = {}): Promise<AsanaNumberField[]> {
  const rows = await listAll<{ gid?: string; name?: string; resource_subtype?: string; format?: string }>(
    `workspaces/${encodeURIComponent(workspaceGid)}/custom_fields?opt_fields=name,resource_subtype,format`,
    token,
    options,
  );
  return rows
    .filter((f) => f.gid && f.resource_subtype === "number")
    .map((f) => ({ gid: String(f.gid), name: String(f.name ?? "").slice(0, 300), format: f.format ?? null }));
}

/**
 * A project's tasks: open tasks plus tasks completed since `completedSince`, or, with
 * `modifiedSince`, only the tasks changed since then (completed or not).
 */
export async function listProjectTasks(
  token: string,
  projectGid: string,
  since: { completedSince: string; modifiedSince?: string | null },
  options: AsanaFetchOptions = {},
): Promise<ApiTask[]> {
  const params = new URLSearchParams({ project: projectGid, opt_fields: TASK_OPT_FIELDS });
  if (since.modifiedSince) params.set("modified_since", since.modifiedSince);
  else params.set("completed_since", since.completedSince);
  return listAll<ApiTask>(`tasks?${params.toString()}`, token, options, 5_000);
}

/** One task, for a pasted task URL. */
export async function getTask(token: string, taskGid: string, options: AsanaFetchOptions = {}): Promise<ApiTask> {
  const body = await request<{ data?: ApiTask }>(`tasks/${encodeURIComponent(taskGid)}?opt_fields=${TASK_OPT_FIELDS}`, token, options);
  if (!body.data) throw new AsanaHttpError(`tasks/${taskGid}`, 404);
  return body.data;
}
