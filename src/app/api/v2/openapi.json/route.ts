import { appOrigin } from "@/brand/legal";
import { openApiDocument } from "@/domain/harvest-api/openapi";

// The OpenAPI 3.1 document of /api/v2, generated from the route table, with this instance's
// address as the server. The same document with a placeholder server is committed at
// docs/api/openapi.json.

export function GET(request: Request) {
  const origin = appOrigin() ?? new URL(request.url).origin;
  return Response.json(openApiDocument(`${origin}/api/v2`), { headers: { "Cache-Control": "public, max-age=300" } });
}
