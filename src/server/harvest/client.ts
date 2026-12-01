// Read-only Harvest API v2 client. Only GET requests.
import type {
  HarvestClient,
  HarvestProject,
  HarvestTask,
  HarvestTaskAssignment,
  HarvestTimeEntry,
  HarvestUser,
  HarvestUserAssignment,
} from "./map";
import type { HarvestSource } from "./import";

export type HarvestCreds = { token: string; accountId: string };

export type FetchOptions = {
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  sleep?: (ms: number) => Promise<void>;
  /** Gives up after this many 429 responses in a row. */
  maxRetries?: number;
};

const BASE_URL = "https://api.harvestapp.com/v2/";
const USER_AGENT = "time-tracker-import";
/** The largest page Harvest's list endpoints allow (1 to 2000, per the API v2 docs). */
export const PER_PAGE = 2000;

const headers = (creds: HarvestCreds) => ({
  Authorization: `Bearer ${creds.token}`,
  "Harvest-Account-Id": creds.accountId,
  "User-Agent": USER_AGENT,
  Accept: "application/json",
});

/**
 * Yields every record of a Harvest list endpoint, such as "clients" or "time_entries",
 * following links.next. On HTTP 429 it waits Retry-After seconds and tries again.
 */
export async function* fetchAll<T>(
  path: string,
  creds: HarvestCreds,
  options: FetchOptions = {},
): AsyncGenerator<T> {
  const doFetch = options.fetch ?? ((url: string, init?: RequestInit) => fetch(url, init));
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const maxRetries = options.maxRetries ?? 10;
  const key = path.split("?")[0].split("/").at(-1)!;

  let url: string | null = `${BASE_URL}${path}${path.includes("?") ? "&" : "?"}per_page=${PER_PAGE}`;
  let retries = 0;
  while (url) {
    const res = await doFetch(url, {
      method: "GET",
      headers: headers(creds),
    });
    if (res.status === 429) {
      if (++retries > maxRetries) throw new Error(`Harvest ${path}: still rate limited after ${maxRetries} retries`);
      const seconds = Number(res.headers.get("Retry-After"));
      await sleep((Number.isFinite(seconds) && seconds > 0 ? seconds : 15) * 1000);
      continue;
    }
    retries = 0;
    if (!res.ok) {
      throw new Error(`Harvest ${path}: HTTP ${res.status}`);
    }
    const body = (await res.json()) as Record<string, unknown> & { links?: { next?: string | null } };
    const items = body[key];
    if (!Array.isArray(items)) throw new Error(`Harvest ${path}: response has no "${key}" list`);
    for (const item of items) yield item as T;
    url = body.links?.next ?? null;
  }
}

/**
 * Record counts of lists the import does not read (expenses, invoices, estimates), from each
 * list's total_entries with one record per page.
 */
export async function harvestCounts(
  creds: HarvestCreds,
  options: FetchOptions = {},
  lists: readonly string[] = ["expenses", "invoices", "estimates"],
): Promise<Record<string, number>> {
  const doFetch = options.fetch ?? ((url: string, init?: RequestInit) => fetch(url, init));
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const out: Record<string, number> = {};
  for (const list of lists) {
    for (let attempt = 0; ; attempt++) {
      const res = await doFetch(`${BASE_URL}${list}?per_page=1`, { method: "GET", headers: headers(creds) });
      if (res.status === 429 && attempt < (options.maxRetries ?? 10)) {
        const seconds = Number(res.headers.get("Retry-After"));
        await sleep((Number.isFinite(seconds) && seconds > 0 ? seconds : 15) * 1000);
        continue;
      }
      if (!res.ok) throw new Error(`Harvest ${list}: HTTP ${res.status}`);
      const body = (await res.json()) as { total_entries?: number };
      out[list] = body.total_entries ?? 0;
      break;
    }
  }
  return out;
}

/** A HarvestSource that reads every list from the Harvest API as the import walks it. */
export function harvestSource(creds: HarvestCreds, options: FetchOptions = {}): HarvestSource {
  return {
    clients: fetchAll<HarvestClient>("clients", creds, options),
    tasks: fetchAll<HarvestTask>("tasks", creds, options),
    users: fetchAll<HarvestUser>("users", creds, options),
    projects: fetchAll<HarvestProject>("projects", creds, options),
    taskAssignments: fetchAll<HarvestTaskAssignment>("task_assignments", creds, options),
    userAssignments: fetchAll<HarvestUserAssignment>("user_assignments", creds, options),
    timeEntries: fetchAll<HarvestTimeEntry>("time_entries", creds, options),
  };
}
