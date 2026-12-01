/**
 * Creates, or finds and resets, a confirmed password user for local development and
 * end-to-end tests. Its email and password are E2E_EMAIL and E2E_PASSWORD in .env.local.
 * When they are missing, this script adds them (email e2e@timetracker.test, a random
 * password) and adds ALLOW_PASSWORD_SIGN_IN=1. It never prints the password.
 *
 *   pnpm dev-user
 */
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const ENV_FILE = join(ROOT, ".env.local");

function ensureEnv() {
  const current = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8") : "";
  const has = (name: string) => new RegExp(`^${name}=.+`, "m").test(current);
  const lines: string[] = [];
  if (!has("E2E_EMAIL")) lines.push("E2E_EMAIL=e2e@timetracker.test");
  if (!has("E2E_PASSWORD")) lines.push(`E2E_PASSWORD=${randomBytes(24).toString("base64url")}`);
  if (!has("ALLOW_PASSWORD_SIGN_IN")) lines.push("ALLOW_PASSWORD_SIGN_IN=1");
  if (lines.length > 0) {
    const prefix = current.length === 0 || current.endsWith("\n") ? "" : "\n";
    appendFileSync(ENV_FILE, `${prefix}${lines.join("\n")}\n`);
    console.log(`Added ${lines.map((l) => l.split("=")[0]).join(", ")} to .env.local.`);
  }
  process.loadEnvFile(ENV_FILE);
}

async function main() {
  ensureEnv();
  const email = process.env.E2E_EMAIL!;
  const password = process.env.E2E_PASSWORD!;

  // Imported after the env file is loaded. Run with --conditions=react-server so the
  // server-only guard in this module resolves to its empty build.
  const { createServiceSupabase } = await import("../src/lib/supabase/service");
  const admin = createServiceSupabase().auth.admin;

  let existingId: string | null = null;
  for (let page = 1; !existingId; page++) {
    const { data, error } = await admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(`Could not list users: ${error.message}`);
    const match = data.users.find((u) => u.email?.toLowerCase() === email.toLowerCase());
    if (match) existingId = match.id;
    if (data.users.length < 200) break;
  }

  if (existingId) {
    const { error } = await admin.updateUserById(existingId, { password, email_confirm: true });
    if (error) throw new Error(`Could not update ${email}: ${error.message}`);
    console.log(`Updated ${email} (${existingId}): confirmed, password reset from .env.local.`);
  } else {
    const { data, error } = await admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: "E2E Tester" },
    });
    if (error) throw new Error(`Could not create ${email}: ${error.message}`);
    console.log(`Created ${email} (${data.user.id}), confirmed.`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
