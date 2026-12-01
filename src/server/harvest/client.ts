// Read-only Harvest API v2 client. Only GET requests.
//
// HARVEST_API_BASE_URL points the client at another server with the same API, such as the local
// fake in scripts/fake-harvest.ts for tests and development. A production build refuses it unless
// HARVEST_API_ALLOW_CUSTOM=1, so a stray variable cannot send a real token elsewhere.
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

export const HARVEST_API_URL = "https://api.harvestapp.com/v2/";

/** The API base URL, ending in a slash. */
export function harvestBaseUrl(env: Record<string, string | undefined> = process.env): string {
  const custom = env.HARVEST_API_BASE_URL?.trim();
  if (!custom) return HARVEST_API_URL;
  if (env.NODE_ENV === "production" && env.HARVEST_API_ALLOW_CUSTOM !== "1") {
    throw new Error("HARVEST_API_BASE_URL is set in a production build without HARVEST_API_ALLOW_CUSTOM=1.");
  }
  const url = new URL(custom);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("HARVEST_API_BASE_URL must be an http or https URL.");
  return url.toString().endsWith("/") ? url.toString() : `${url.toString()}/`;
}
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

  let url: string | null = `${harvestBaseUrl()}${path}${path.includes("?") ? "&" : "?"}per_page=${PER_PAGE}`;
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
    if (!res.ok) throw new HarvestHttpError(path, res.status);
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
      const res = await doFetch(`${harvestBaseUrl()}${list}?per_page=1`, { method: "GET", headers: headers(creds) });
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

/**
 * A HarvestSource that reads every list from the Harvest API as the import walks it. With from,
 * time entries before that day are not requested (Harvest's from filter on spent_date).
 */
export function harvestSource(creds: HarvestCreds, options: FetchOptions & { from?: string | null } = {}): HarvestSource {
  const from = options.from && /^\d{4}-\d{2}-\d{2}$/.test(options.from) ? options.from : null;
  return {
    clients: fetchAll<HarvestClient>("clients", creds, options),
    tasks: fetchAll<HarvestTask>("tasks", creds, options),
    users: fetchAll<HarvestUser>("users", creds, options),
    projects: fetchAll<HarvestProject>("projects", creds, options),
    taskAssignments: fetchAll<HarvestTaskAssignment>("task_assignments", creds, options),
    userAssignments: fetchAll<HarvestUserAssignment>("user_assignments", creds, options),
    timeEntries: fetchAll<HarvestTimeEntry>(from ? `time_entries?from=${from}` : "time_entries", creds, options),
  };
}

/** Thrown for a Harvest response other than 2xx or 429, with its status. */
export class HarvestHttpError extends Error {
  constructor(
    readonly path: string,
    readonly status: number,
  ) {
    super(`Harvest ${path}: HTTP ${status}`);
  }
}

/** One GET of a single object, such as "users/me", with the same 429 handling as fetchAll. */
export async function fetchOne<T>(path: string, creds: HarvestCreds, options: FetchOptions = {}): Promise<T> {
  const doFetch = options.fetch ?? ((url: string, init?: RequestInit) => fetch(url, init));
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const maxRetries = options.maxRetries ?? 10;
  for (let attempt = 0; ; attempt++) {
    const res = await doFetch(`${harvestBaseUrl()}${path}`, { method: "GET", headers: headers(creds) });
    if (res.status === 429) {
      if (attempt >= maxRetries) throw new Error(`Harvest ${path}: still rate limited after ${maxRetries} retries`);
      const seconds = Number(res.headers.get("Retry-After"));
      await sleep((Number.isFinite(seconds) && seconds > 0 ? seconds : 15) * 1000);
      continue;
    }
    if (!res.ok) throw new HarvestHttpError(path, res.status);
    return (await res.json()) as T;
  }
}

export type HarvestMe = {
  id: number;
  first_name: string;
  last_name: string;
  email: string;
  access_roles?: string[];
  roles?: string[];
};

export type HarvestConnection = {
  /** The company name, or null when the token cannot read the company (only administrators can). */
  companyName: string | null;
  personName: string;
  personEmail: string;
  /** True when the token's person is a Harvest administrator. */
  isAdmin: boolean;
};

/**
 * Checks the token against users/me (any person can read their own record) and company (an
 * administrator only). Throws HarvestHttpError 401 or 403 when Harvest refuses the token.
 */
export async function checkConnection(creds: HarvestCreds, options: FetchOptions = {}): Promise<HarvestConnection> {
  const me = await fetchOne<HarvestMe>("users/me", creds, options);
  const isAdmin = (me.access_roles ?? []).includes("administrator");
  let companyName: string | null = null;
  try {
    const company = await fetchOne<{ name?: string }>("company", creds, options);
    companyName = typeof company.name === "string" ? company.name : null;
  } catch (error) {
    if (!(error instanceof HarvestHttpError && error.status === 403)) throw error;
  }
  return {
    companyName,
    personName: `${me.first_name ?? ""} ${me.last_name ?? ""}`.trim(),
    personEmail: me.email ?? "",
    isAdmin,
  };
}
