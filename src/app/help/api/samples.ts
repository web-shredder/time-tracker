import type { Route } from "@/domain/harvest-api/routes";
import { curlFor, EXAMPLE_HEADERS, exampleRequest } from "./_content";

// The code samples of an endpoint in three languages, each written from the same example request
// (exampleRequest in _content.ts), so the curl, JavaScript and Python of a section cannot disagree.

export type Lang = "curl" | "javascript" | "python";
export const LANGS: { id: Lang; label: string; highlight: "shell" | "js" | "python" }[] = [
  { id: "curl", label: "curl", highlight: "shell" },
  { id: "javascript", label: "JavaScript", highlight: "js" },
  { id: "python", label: "Python", highlight: "python" },
];

const ENV: Record<string, { js: string; py: string }> = {
  $TOKEN: { js: "process.env.TOKEN", py: 'os.environ["TOKEN"]' },
  $ACCOUNT_ID: { js: "process.env.ACCOUNT_ID", py: 'os.environ["ACCOUNT_ID"]' },
};

function jsHeader(value: string): string {
  if (value === "Bearer $TOKEN") return "`Bearer ${process.env.TOKEN}`";
  return ENV[value]?.js ?? JSON.stringify(value);
}

function pyHeader(value: string): string {
  if (value === "Bearer $TOKEN") return 'f"Bearer {os.environ[\'TOKEN\']}"';
  return ENV[value]?.py ?? JSON.stringify(value);
}

/** A JSON value as a Python literal. */
function py(value: unknown, indent: string): string {
  if (value === null) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  if (Array.isArray(value)) return `[${value.map((v) => py(v, indent)).join(", ")}]`;
  if (typeof value === "object") {
    const inner = `${indent}    `;
    const rows = Object.entries(value as Record<string, unknown>).map(([k, v]) => `${inner}${JSON.stringify(k)}: ${py(v, inner)},`);
    return `{\n${rows.join("\n")}\n${indent}}`;
  }
  return JSON.stringify(value);
}

function js(value: unknown, indent: string): string {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const inner = `${indent}  `;
    const rows = Object.entries(value as Record<string, unknown>).map(([k, v]) => `${inner}${k}: ${js(v, inner)},`);
    return `{\n${rows.join("\n")}\n${indent}}`;
  }
  return JSON.stringify(value);
}

export function javascriptFor(route: Route, base: string): string {
  const req = exampleRequest(route, base);
  const headers = EXAMPLE_HEADERS.map(([n, v]) => `    "${n}": ${jsHeader(v)},`);
  if (req.body) headers.push('    "Content-Type": "application/json",');
  const lines = [`const response = await fetch("${req.url}", {`];
  if (req.method !== "GET") lines.push(`  method: "${req.method}",`);
  lines.push("  headers: {", ...headers, "  },");
  if (req.body) lines.push(`  body: JSON.stringify(${js(req.body, "  ")}),`);
  lines.push("});");
  lines.push(route.response.kind === "empty" ? "console.log(response.status);" : "const data = await response.json();");
  return lines.join("\n");
}

export function pythonFor(route: Route, base: string): string {
  const req = exampleRequest(route, base);
  const lines = ["import os", "import requests", "", `response = requests.${req.method.toLowerCase()}(`, `    "${req.url}",`, "    headers={"];
  for (const [n, v] of EXAMPLE_HEADERS) lines.push(`        "${n}": ${pyHeader(v)},`);
  lines.push("    },");
  if (req.body) lines.push(`    json=${py(req.body, "    ")},`);
  lines.push(")");
  lines.push(route.response.kind === "empty" ? "print(response.status_code)" : "data = response.json()");
  return lines.join("\n");
}

export function samplesFor(route: Route, base: string): Record<Lang, string> {
  return { curl: curlFor(route, base), javascript: javascriptFor(route, base), python: pythonFor(route, base) };
}
