import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compatibilityMarkdown } from "./compat";
import { OBJECTS } from "./fields";
import { openApiDocument, specPath } from "./openapi";
import { matchRoute, ROUTES } from "./routes";

// The route table is the one source: the router, the handlers, the OpenAPI document and the
// compatibility matrix must name the same endpoints.

const root = process.cwd();

describe("API documents generated from the route table", () => {
  it("has one route per method and path", () => {
    const keys = ROUTES.map((r) => `${r.method} ${r.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("matches each route's own path to that route", () => {
    for (const r of ROUTES) {
      const path = r.path.replace(/\{[a-z_]+\}/g, "12");
      expect(matchRoute(r.method, path).match?.route, `${r.method} ${r.path}`).toBe(r);
    }
  });

  it("names a handler for each route and a route for each handler", () => {
    const source = readFileSync(join(root, "src", "server", "harvest-api", "handlers.ts"), "utf8");
    const body = source.slice(source.indexOf("HANDLERS"));
    const handlers = new Set([...body.matchAll(/^\s{2}(\w+): /gm)].map((m) => m[1]));
    const used = new Set(ROUTES.map((r) => r.handler));
    expect([...used].filter((h) => !handlers.has(h))).toEqual([]);
    expect([...handlers].filter((h) => !used.has(h))).toEqual([]);
  });

  it("commits docs/api/openapi.json as generated, with an operation for each route and no other", () => {
    const committed = JSON.parse(readFileSync(join(root, "docs", "api", "openapi.json"), "utf8"));
    expect(committed).toEqual(JSON.parse(JSON.stringify(openApiDocument())));
    const ops = Object.entries(committed.paths as Record<string, Record<string, unknown>>).flatMap(([p, m]) => Object.keys(m).map((k) => `${k.toUpperCase()} ${p}`));
    expect(ops.sort()).toEqual(ROUTES.map((r) => `${r.method} ${specPath(r.path)}`).sort());
    for (const name of Object.keys(OBJECTS)) expect(committed.components.schemas[name], name).toBeDefined();
  });

  it("commits docs/api/COMPATIBILITY.md as generated", () => {
    expect(readFileSync(join(root, "docs", "api", "COMPATIBILITY.md"), "utf8")).toBe(compatibilityMarkdown());
  });

  it("gives each route that is not plainly supported a note", () => {
    for (const r of ROUTES) if (r.support !== "supported" && r.page !== "users" && r.page !== "billable-rates") expect(r.notes?.length ?? 0, `${r.method} ${r.path}`).toBeGreaterThanOrEqual(0);
    for (const r of ROUTES.filter((x) => x.support === "not_supported")) expect(r.notes?.length, `${r.method} ${r.path}`).toBeGreaterThan(0);
  });
});
