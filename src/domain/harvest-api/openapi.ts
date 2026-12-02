// The OpenAPI 3.1 document of /api/v2, generated from the route table (routes.ts) and the object
// fields (fields.ts), so it cannot drift from what the router serves. The committed copy is
// docs/api/openapi.json (scripts/harvest-api-docs.ts writes it; a test compares them).

import { OBJECTS, type FieldType, type ObjectName } from "./fields";
import { ROUTES, type Param, type Route } from "./routes";

type Schema = Record<string, unknown>;

export const SPEC_SERVER_PLACEHOLDER = "https://time-tracker.example.com/api/v2";

function fieldSchema(type: FieldType | Param["type"], nullable = false): Schema {
  let s: Schema;
  if (typeof type === "object") {
    s = "object" in type ? { $ref: `#/components/schemas/${type.object}` } : { type: "array", items: { $ref: `#/components/schemas/${type.array}` } };
  } else {
    switch (type) {
      case "integer":
        s = { type: "integer", format: "int64" };
        break;
      case "number":
        s = { type: "number" };
        break;
      case "boolean":
        s = { type: "boolean" };
        break;
      case "date":
        s = { type: "string", format: "date" };
        break;
      case "datetime":
        s = { type: "string", format: "date-time" };
        break;
      case "time":
        s = { type: "string", description: "A time of day such as 9:30am." };
        break;
      case "string[]":
        s = { type: "array", items: { type: "string" } };
        break;
      case "integer[]":
        s = { type: "array", items: { type: "integer" } };
        break;
      case "object":
        s = { type: "object" };
        break;
      default:
        s = { type: "string" };
    }
  }
  if (!nullable) return s;
  if ("$ref" in s) return { oneOf: [s, { type: "null" }] };
  return { ...s, type: [s.type as string, "null"] };
}

function objectSchema(name: ObjectName): Schema {
  const fields = OBJECTS[name];
  return {
    type: "object",
    additionalProperties: false,
    required: fields.map((f) => f.name),
    properties: Object.fromEntries(fields.map((f) => [f.name, { ...fieldSchema(f.type, f.nullable), description: f.note ? `${f.text} ${f.note}` : f.text }])),
  };
}

const PAGINATION: Schema = {
  per_page: { type: "integer" },
  total_pages: { type: "integer" },
  total_entries: { type: "integer" },
  next_page: { type: ["integer", "null"] },
  previous_page: { type: ["integer", "null"] },
  page: { type: "integer" },
  links: {
    type: "object",
    properties: {
      first: { type: "string" },
      next: { type: ["string", "null"] },
      previous: { type: ["string", "null"] },
      last: { type: "string" },
    },
  },
};

function responseSchema(route: Route): Schema | null {
  const r = route.response;
  if (r.kind === "object") return { $ref: `#/components/schemas/${r.object}` };
  if (r.kind === "list") {
    return {
      type: "object",
      required: [r.key, ...Object.keys(PAGINATION)],
      properties: { [r.key]: { type: "array", items: { $ref: `#/components/schemas/${r.object}` } }, ...PAGINATION },
    };
  }
  return null;
}

/** "/v2/users/{user_id}" as the OpenAPI path under the /api/v2 server: "/users/{user_id}". */
export const specPath = (path: string) => path.replace(/^\/v2/, "") || "/";

const ERROR = { $ref: "#/components/responses/Error" };

export function openApiDocument(server = SPEC_SERVER_PLACEHOLDER): Schema {
  const paths: Record<string, Record<string, Schema>> = {};
  for (const route of ROUTES) {
    const path = specPath(route.path);
    const params = [...route.path.matchAll(/\{([a-z_]+)\}/g)].map((m) => ({ name: m[1], in: "path", required: true, schema: { type: "integer", format: "int64" } }));
    const query = (route.query ?? []).map((q) => ({ name: q.name, in: "query", required: q.required === true, description: q.text, schema: fieldSchema(q.type) }));
    const body = route.body?.length
      ? {
          required: route.body.some((b) => b.required),
          content: Object.fromEntries(
            ["application/json", "application/x-www-form-urlencoded"].map((type) => [
              type,
              {
                schema: {
                  type: "object",
                  required: route.body!.filter((b) => b.required).map((b) => b.name),
                  properties: Object.fromEntries(route.body!.map((b) => [b.name, { ...fieldSchema(b.type), description: b.text }])),
                },
              },
            ]),
          ),
        }
      : undefined;
    const schema = responseSchema(route);
    const success = route.support === "not_supported" && route.handler !== "emptyList" && route.handler !== "emptyReport" ? null : route.status;
    const responses: Record<string, unknown> = {};
    if (success !== null) responses[String(success)] = schema ? { description: "OK", content: { "application/json": { schema } } } : { description: "OK, with no body." };
    for (const code of ["400", "401", "403", "404", "422", "429"]) responses[code] = ERROR;
    (paths[path] ??= {})[route.method.toLowerCase()] = {
      operationId: `${route.method.toLowerCase()}${path.replace(/[{}]/g, "").replace(/[/_](\w)/g, (_m, c: string) => c.toUpperCase())}`,
      summary: route.summary,
      description: [route.support === "supported" ? "Supported." : route.support === "differences" ? "Supported with differences." : "Not supported.", ...(route.notes ?? [])].join(" "),
      tags: [route.page],
      "x-support": route.support,
      "x-scope": route.scope,
      ...(route.report ? { "x-rate-limit": "100 requests in 15 minutes" } : { "x-rate-limit": "100 requests in 15 seconds" }),
      parameters: [...params, ...query],
      ...(body ? { requestBody: body } : {}),
      responses,
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "Time tracker API, Harvest API v2 compatible",
      version: "2.0.0",
      description:
        "The paths, parameters and objects of Harvest API v2. Send Authorization: Bearer <token>, Harvest-Account-Id: <account id> and a User-Agent. Each operation says whether it is supported, supported with differences or not supported. docs/api/COMPATIBILITY.md lists the differences.",
    },
    servers: [{ url: server }],
    security: [{ bearer: [], account: [] }],
    paths,
    components: {
      securitySchemes: {
        bearer: { type: "http", scheme: "bearer", description: "A workspace API token, created in Settings, API tokens." },
        account: { type: "apiKey", in: "header", name: "Harvest-Account-Id", description: "The workspace's account id, or its slug." },
      },
      responses: {
        Error: {
          description: "An error, in Harvest's shapes: a 401 has error and error_description; a 404 for a record has status and error; 400 and 422 have message only; 403, 413, 429 and 500 have status, error and message. An unknown path is a 404 HTML page.",
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: { status: { type: "integer" }, error: { type: "string" }, error_description: { type: "string" }, message: { type: "string" } },
              },
            },
          },
        },
      },
      schemas: Object.fromEntries((Object.keys(OBJECTS) as ObjectName[]).map((n) => [n, objectSchema(n)])),
    },
  };
}
