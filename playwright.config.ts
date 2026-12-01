// End-to-end tests against a running development server (pnpm dev) and the fake Harvest API
// (pnpm fake-harvest). Sign-in uses the password form (ALLOW_PASSWORD_SIGN_IN=1, E2E_EMAIL and
// E2E_PASSWORD in .env.local); the sign-in state file goes to E2E_STATE_DIR, outside the
// repository, because it holds session tokens.
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

export const STATE_FILE = join(process.env.E2E_STATE_DIR ?? tmpdir(), "time-tracker-e2e-state.json");

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 300_000,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    viewport: { width: 1440, height: 900 },
  },
});
