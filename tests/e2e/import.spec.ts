// The guided Harvest import, end to end, against the fake Harvest API (scripts/fake-harvest.ts).
//
//   pnpm fake-harvest                      in one terminal
//   HARVEST_API_BASE_URL=http://localhost:4799/v2/ in .env.local, then pnpm dev
//   IMPORT_E2E_SLUG=<a throwaway workspace the E2E user owns> pnpm exec playwright test tests/e2e/import.spec.ts
//
// Never point it at a workspace with real data: it imports the fake account into IMPORT_E2E_SLUG.
// Optional throwaway workspaces for more cases: IMPORT_E2E_LARGE_SLUG (20,000 entries, a reload
// mid-import, timing), IMPORT_E2E_FAIL_SLUG (an import that fails after it starts writing) and
// IMPORT_E2E_PAID_SLUG (the Paid media list before mapping).
// SCREENSHOTS=1 also writes screenshots to docs/screens/phase-2/import/.
import { expect, test, type Page } from "@playwright/test";

const slug = process.env.IMPORT_E2E_SLUG ?? "";
const shots = process.env.SCREENSHOTS === "1";
const url = `/w/${slug}/settings/import`;
const urlOf = (s: string) => `/w/${s}/settings/import`;
const throwaway = (s: string | undefined) => Boolean(s && /^import-test-/.test(s));

async function signIn(page: Page) {
  await page.goto("/sign-in");
  const form = page.getByRole("form", { name: "Development sign-in" });
  await form.getByLabel("Email").fill(process.env.E2E_EMAIL ?? "");
  await form.getByLabel("Password").fill(process.env.E2E_PASSWORD ?? "");
  await form.getByRole("button", { name: "Sign in with password" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/sign-in"));
}

/** Scrolls the step (or the page top) into view and saves the 1440 by 900 viewport, without the development overlay. */
async function shot(page: Page, name: string, step?: number) {
  if (!shots) return;
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
  if (step) await page.locator(`#step-${step}`).evaluate((el) => el.scrollIntoView({ block: "start" }));
  await page.waitForTimeout(300);
  await page.screenshot({ path: `docs/screens/phase-2/import/${name}.png` });
}

/** Fails the test on any error the browser console reports. */
function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

async function previewAndStart(page: Page) {
  await page.getByRole("button", { name: "Preview import" }).click();
  await expect(page.getByRole("heading", { name: "Hours per year" })).toBeVisible({ timeout: 120_000 });
  await page.getByRole("button", { name: "Start import" }).click();
}

async function connect(page: Page, token: string) {
  await page.getByLabel("Account ID").fill(" 123456 ");
  await page.getByLabel("Personal access token").fill(`Bearer ${token}  `);
  await page.getByRole("button", { name: "Check connection" }).click();
}

test.describe.configure({ mode: "serial" });

test.beforeAll(() => {
  if (!/^import-test-/.test(slug)) throw new Error("Set IMPORT_E2E_SLUG to a throwaway import-test-* workspace.");
});

test("a token without administrator access is detected before anything runs", async ({ page }) => {
  const errors = watchConsole(page);
  await signIn(page);
  await page.goto(url);
  await expect(page.getByRole("heading", { name: "Import from Harvest" })).toBeVisible();
  await shot(page, "1-connect-1440");
  await connect(page, "fake-member");
  await expect(page.getByText("is not a Harvest administrator", { exact: false }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Preview import" })).toHaveCount(0);
  await shot(page, "1-connect-non-admin-1440");
  expect(errors).toEqual([]);
});

test("connect, preview, import, compare, map tasks with undo, and re-run", async ({ page }) => {
  const errors = watchConsole(page);
  await signIn(page);
  await page.goto(url);
  await connect(page, "fake-admin-small");
  await expect(page.getByText("Connected to Example Agency as Alex Example, a Harvest administrator.")).toBeVisible();

  await page.getByRole("button", { name: "Preview import" }).click();
  await expect(page.getByRole("heading", { name: "Hours per year" })).toBeVisible({ timeout: 120_000 });
  await expect(page.getByText("Before you import")).toBeVisible();
  await shot(page, "2-preview-1440", 2);

  await page.getByRole("button", { name: "Start import" }).click();
  await expect(page.getByRole("heading", { name: "Harvest compared with this workspace" })).toBeVisible({ timeout: 240_000 });
  await expect(page.getByText(/rows to map/)).toBeVisible({ timeout: 30_000 });
  await shot(page, "3-import-done-1440", 3);

  await expect(page.getByRole("button", { name: "Apply task mapping" })).toBeVisible();
  await shot(page, "4-tasks-1440", 4);
  await page.getByRole("button", { name: "Apply task mapping" }).click();
  await expect(page.getByRole("button", { name: "Undo task mapping" })).toBeVisible({ timeout: 60_000 });
  await shot(page, "4-tasks-applied-1440", 4);
  await page.getByRole("button", { name: "Undo task mapping" }).click();
  await expect(page.getByRole("button", { name: "Apply task mapping" })).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Apply task mapping" }).click();
  await expect(page.getByRole("button", { name: "Undo task mapping" })).toBeVisible({ timeout: 60_000 });

  await shot(page, "5-next-steps-1440", 5);

  // A second run updates in place: nothing new.
  await page.getByRole("button", { name: "Preview again" }).click();
  await expect(page.getByRole("heading", { name: "Hours per year" })).toBeVisible({ timeout: 120_000 });
  await page.getByRole("button", { name: "Start import again" }).click();
  await expect(page.locator("#step-3").getByText("Time entries", { exact: true })).toBeVisible({ timeout: 240_000 });
  await expect(page.locator("#step-3 dd").filter({ hasText: /^0 new,/ }).first()).toBeVisible({ timeout: 240_000 });

  // The phone layout and dark mode.
  if (shots) {
    await page.setViewportSize({ width: 390, height: 844 });
    await shot(page, "phone-1-connect-390", 1);
    await shot(page, "phone-3-import-390", 3);
    await shot(page, "phone-4-tasks-390", 4);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "dark" });
    await shot(page, "dark-3-import-1440", 3);
    await shot(page, "dark-4-tasks-1440", 4);
    await page.emulateMedia({ colorScheme: "light" });
  }
  expect(errors).toEqual([]);
});

test("a large account imports with progress that survives a reload", async ({ page }) => {
  const large = process.env.IMPORT_E2E_LARGE_SLUG;
  test.skip(!throwaway(large), "IMPORT_E2E_LARGE_SLUG not set");
  await signIn(page);
  await page.goto(urlOf(large!));
  await connect(page, "fake-admin-large");
  await previewAndStart(page);
  await expect(page.getByText(/^Step \d+ of 21\./)).toBeVisible({ timeout: 60_000 });
  await shot(page, "3-import-running-1440", 3);
  // Reload: the token is gone from the page, the progress continues from the run's row.
  await page.reload();
  await expect(page.getByText("Importing.", { exact: false })).toBeVisible({ timeout: 30_000 });
  await shot(page, "3-import-after-reload-1440", 3);
  await expect(page.getByRole("heading", { name: "Harvest compared with this workspace" })).toBeVisible({ timeout: 300_000 });
  const line = await page.locator("#step-3").getByText(/^Imported .* in /).textContent();
  console.log(`Large account: ${line}`);
});

test("a failing import saves nothing and says what to do", async ({ page }) => {
  const fail = process.env.IMPORT_E2E_FAIL_SLUG;
  test.skip(!throwaway(fail), "IMPORT_E2E_FAIL_SLUG not set");
  await signIn(page);
  await page.goto(urlOf(fail!));
  await connect(page, "fake-failing");
  await previewAndStart(page);
  await expect(page.getByText("The import did not finish", { exact: true })).toBeVisible({ timeout: 120_000 });
  await shot(page, "3-import-failed-1440", 3);
});

test("the Paid media list can be chosen before mapping", async ({ page }) => {
  const paid = process.env.IMPORT_E2E_PAID_SLUG;
  test.skip(!throwaway(paid), "IMPORT_E2E_PAID_SLUG not set");
  await signIn(page);
  await page.goto(urlOf(paid!));
  await connect(page, "fake-admin-small");
  await previewAndStart(page);
  await expect(page.getByRole("heading", { name: "Which list fits your agency?" })).toBeVisible({ timeout: 240_000 });
  await page.getByLabel("Standard task list").selectOption({ label: "Paid media" });
  await page.getByRole("button", { name: "Use this list" }).click();
  // The server's answer names the new list as current.
  await expect(page.getByLabel("Standard task list").locator("option", { hasText: "Paid media (current)" })).toHaveCount(1, { timeout: 60_000 });
  const chosen = await page.getByLabel("Standard task for PPC Management, client work").evaluate((el) => (el as HTMLSelectElement).selectedOptions[0]?.text);
  expect(chosen).toBe("Campaign management (Optimize)");
  await shot(page, "4-tasks-paid-media-1440", 4);
  await page.getByRole("button", { name: "Apply task mapping" }).click();
  await expect(page.getByRole("button", { name: "Undo task mapping" })).toBeVisible({ timeout: 60_000 });
});

test("the Tasks screen links unmapped imported tasks and offers another standard list before time is logged", async ({ page }) => {
  const large = process.env.IMPORT_E2E_LARGE_SLUG;
  const fail = process.env.IMPORT_E2E_FAIL_SLUG;
  test.skip(!throwaway(large) || !throwaway(fail), "IMPORT_E2E_LARGE_SLUG and IMPORT_E2E_FAIL_SLUG not set");
  await signIn(page);
  // The large workspace was imported above and not mapped.
  await page.goto(`/w/${large}/tasks`);
  await expect(page.getByRole("heading", { name: /tasks from Harvest are not on the standard list/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Use a different standard list" })).toHaveCount(0);
  await shot(page, "tasks-unmapped-notice-1440");
  await page.getByRole("link", { name: "Map imported tasks" }).click();
  await expect(page.getByRole("heading", { name: "Import from Harvest" })).toBeVisible();
  // The failed import left the other workspace without time: its list can still be swapped.
  await page.goto(`/w/${fail}/tasks`);
  await page.getByRole("button", { name: "Use a different standard list" }).click();
  await expect(page.getByRole("dialog", { name: "Use a different standard list" })).toBeVisible();
  await shot(page, "tasks-template-dialog-1440");
  await page.getByRole("button", { name: "Use Paid media" }).click();
  await expect(page.getByText("Standard list changed to Paid media.")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Media planning", { exact: true })).toBeVisible();
});
