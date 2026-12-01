import { describe, expect, it } from "vitest";
import { checkConnection, fetchAll, harvestBaseUrl, HarvestHttpError, HARVEST_API_URL } from "./client";

const creds = { token: "test-token-not-real", accountId: "123456" };

function fakeFetch(routes: Record<string, () => Response>) {
  const calls: string[] = [];
  const fetch = async (url: string) => {
    calls.push(url);
    const path = new URL(url).pathname.replace(/^\/v2\//, "");
    const route = routes[path];
    return route ? route() : new Response("{}", { status: 404 });
  };
  return { fetch, calls };
}

describe("checkConnection", () => {
  it("names the company and the token's person, and sees an administrator", async () => {
    const { fetch } = fakeFetch({
      "users/me": () => Response.json({ id: 1, first_name: "Alex", last_name: "Example", email: "alex@example.com", access_roles: ["administrator"] }),
      company: () => Response.json({ name: "Example Agency" }),
    });
    expect(await checkConnection(creds, { fetch })).toEqual({
      companyName: "Example Agency",
      personName: "Alex Example",
      personEmail: "alex@example.com",
      isAdmin: true,
    });
  });

  it("detects a token without administrator access, whose company read is refused", async () => {
    const { fetch } = fakeFetch({
      "users/me": () => Response.json({ id: 2, first_name: "Blair", last_name: "Example", email: "blair@example.com", access_roles: ["member"] }),
      company: () => new Response("{}", { status: 403 }),
    });
    expect(await checkConnection(creds, { fetch })).toMatchObject({ companyName: null, isAdmin: false });
  });

  it("treats a manager as not an administrator", async () => {
    const { fetch } = fakeFetch({
      "users/me": () => Response.json({ id: 3, first_name: "Casey", last_name: "Example", email: "c@example.com", access_roles: ["manager", "project_creator"] }),
      company: () => new Response("{}", { status: 403 }),
    });
    expect((await checkConnection(creds, { fetch })).isAdmin).toBe(false);
  });

  it("throws the status when Harvest refuses the token", async () => {
    const { fetch } = fakeFetch({ "users/me": () => new Response("{}", { status: 401 }) });
    await expect(checkConnection(creds, { fetch })).rejects.toBeInstanceOf(HarvestHttpError);
  });

  it("waits Retry-After seconds on 429 and tries again", async () => {
    let first = true;
    const slept: number[] = [];
    const { fetch } = fakeFetch({
      clients: () => {
        if (first) {
          first = false;
          return new Response("{}", { status: 429, headers: { "Retry-After": "2" } });
        }
        return Response.json({ clients: [{ id: 1 }], links: { next: null } });
      },
    });
    const out = [];
    for await (const c of fetchAll("clients", creds, { fetch, sleep: async (ms) => void slept.push(ms) })) out.push(c);
    expect(out).toEqual([{ id: 1 }]);
    expect(slept).toEqual([2000]);
  });
});

describe("harvestBaseUrl", () => {
  it("defaults to the Harvest API", () => {
    expect(harvestBaseUrl({})).toBe(HARVEST_API_URL);
  });

  it("uses a custom URL outside production", () => {
    expect(harvestBaseUrl({ HARVEST_API_BASE_URL: "http://localhost:4799/v2", NODE_ENV: "development" })).toBe("http://localhost:4799/v2/");
  });

  it("refuses a custom URL in a production build unless explicitly allowed", () => {
    expect(() => harvestBaseUrl({ HARVEST_API_BASE_URL: "http://localhost:4799/v2/", NODE_ENV: "production" })).toThrow(/HARVEST_API_ALLOW_CUSTOM/);
    expect(harvestBaseUrl({ HARVEST_API_BASE_URL: "http://localhost:4799/v2/", NODE_ENV: "production", HARVEST_API_ALLOW_CUSTOM: "1" })).toBe(
      "http://localhost:4799/v2/",
    );
  });
});
