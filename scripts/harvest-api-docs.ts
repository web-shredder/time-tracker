// Writes docs/api/openapi.json and docs/api/COMPATIBILITY.md from the route table of the
// Harvest-compatible API (src/domain/harvest-api/routes.ts). Run after changing a route:
//   pnpm harvest-api:docs
// src/domain/harvest-api/docs.test.ts fails while the committed files differ from the output.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { compatibilityMarkdown } from "../src/domain/harvest-api/compat";
import { openApiDocument } from "../src/domain/harvest-api/openapi";

const dir = join(process.cwd(), "docs", "api");
writeFileSync(join(dir, "openapi.json"), `${JSON.stringify(openApiDocument(), null, 2)}\n`);
writeFileSync(join(dir, "COMPATIBILITY.md"), compatibilityMarkdown());
console.log("Wrote docs/api/openapi.json and docs/api/COMPATIBILITY.md");
