// Shared helpers for the Harvest import and reconcile scripts.
import { existsSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SkippedRecord } from "../src/server/harvest/reconcile";

export function loadEnv() {
  const file = join(import.meta.dirname, "..", ".env.local");
  if (existsSync(file)) process.loadEnvFile(file);
}

export function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set.`);
  return value;
}

/** Writes skipped records (Harvest ids, reasons, dates and hours; no names or notes) under the OS temp directory. */
export async function writeSkippedFile(records: SkippedRecord[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "harvest-import-"));
  const file = join(dir, "skipped.json");
  await writeFile(file, JSON.stringify(records, null, 1));
  return file;
}
