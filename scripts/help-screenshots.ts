/**
 * Takes every screenshot in the help guides again, from a throwaway workspace with invented data,
 * by doing each guide's steps in the browser. Writes public/help/<guide>/NN-name.webp and the
 * pixel sizes in src/app/help/_content/images.ts. Run it when a screen the guides show changes.
 *
 *   pnpm dev                    # in another terminal: the app on http://localhost:3000
 *   pnpm dev-user               # once: the password user E2E_EMAIL and E2E_PASSWORD in .env.local
 *   pnpm help-screenshots       # every guide
 *   pnpm help-screenshots set-up add-your-team   # only these guides
 *
 * Needs, in .env.local: ALLOW_PASSWORD_SIGN_IN=1 (on the dev server too), E2E_EMAIL, E2E_PASSWORD
 * and DATABASE_URL. HELP_BASE_URL changes the app address.
 *
 * "Move from Harvest" imports the fake Harvest account (scripts/fake-harvest.ts, token
 * fake-admin-small, invented names only). It needs `pnpm fake-harvest` running and the dev server
 * started with HARVEST_API_BASE_URL=http://localhost:4799/v2/ in .env.local; without them that
 * guide is skipped. Never point the dev server at the real Harvest API for this.
 *
 * What it does to the database: adds E2E_EMAIL to app.workspace_creators for the run (when the
 * installation limits workspace creation to invited addresses), creates the workspace "Example
 * Agency" (web addresses help-example and help-harvest), and at the end deletes them and removes the
 * creator row again if this run added it. People are invited at example.com addresses and never
 * sign in, so no account is created for them. Inviting sends an invitation email when the dev
 * server can send email, so the script refuses to run when .env.local has RESEND_API_KEY without
 * EMAIL_DRY_RUN=1 (src/server/email/send.ts): no email leaves during a run. The sign-in state file is kept in the system's
 * temporary folder, outside the repository.
 *
 * Pictures: 1280 by 900 CSS pixels at 2x, light theme, cropped to the part of the screen a step is
 * about, with one 2px warm-black outline around the control the step names. The Next.js
 * development badge and toasts are hidden while capturing. Look at each picture before using it.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type BrowserContext, type Locator, type Page } from "@playwright/test";
import postgres from "postgres";

const ROOT = join(import.meta.dirname, "..");
process.loadEnvFile(join(ROOT, ".env.local"));

const BASE = process.env.HELP_BASE_URL ?? "http://localhost:3000";
const SLUG = "help-example";
const W = `${BASE}/w/${SLUG}`;
/** The second throwaway workspace: empty until the Harvest import fills it from the fake account. */
const HARVEST_SLUG = "help-harvest";
const FAKE_HARVEST = process.env.FAKE_HARVEST_URL ?? "http://localhost:4799/v2/";
const VIEWPORT = { width: 1280, height: 900 };
const MAX_BYTES = 150 * 1024;

const only = process.argv.slice(2);
const wanted = (guide: string) => only.length === 0 || only.includes(guide);

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is missing from .env.local.`);
  return v;
}

const sizes: Record<string, { width: number; height: number }> = {};

/** Months as "YYYY-MM", counted from this month. */
/** Today plus offset days, as YYYY-MM-DD in the local time zone. */
function dayFromNow(offset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function monthFromNow(offset: number): string {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function monthName(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

/** Hides the development badge and toasts, so they never appear in a picture. */
async function quiet(page: Page) {
  await page.addStyleTag({
    content: `nextjs-portal, [data-nextjs-toast], [data-nextjs-dev-tools-button] { display: none !important; }
      [class*="Toast-module"] { visibility: hidden !important; }
      *, *::before, *::after { caret-color: transparent !important; transition: none !important; animation: none !important; }`,
  });
}

async function settle(page: Page) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(400);
}

async function open(page: Page, path: string) {
  await page.goto(`${W}${path}`, { waitUntil: "networkidle" });
  await quiet(page);
  await settle(page);
}

type Box = { x: number; y: number; width: number; height: number };

function union(boxes: Box[]): Box {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  const right = Math.max(...boxes.map((b) => b.x + b.width));
  const bottom = Math.max(...boxes.map((b) => b.y + b.height));
  return { x, y, width: right - x, height: bottom - y };
}

async function boxOf(l: Locator): Promise<Box> {
  const b = await l.boundingBox();
  if (!b) throw new Error(`No box for ${l.toString()}`);
  return b;
}

/**
 * Saves the part of the screen around `region` as public/help/<file>, with an outline around
 * `outline` when given.
 */
async function capture(page: Page, file: string, region: Locator | Locator[], opts: { outline?: Locator; pad?: number; keepFocus?: boolean } = {}) {
  const regions = Array.isArray(region) ? region : [region];
  // No focus ring or text selection in a picture, except where an open menu needs its focus.
  if (!opts.keepFocus) await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  // The first region at the top of the window, below the top bar, so the rest fits under it.
  await regions[0].evaluate((el) => {
    if (el.closest("dialog")) return;
    el.scrollIntoView({ block: "start" });
    window.scrollBy(0, -96);
  });
  await page.waitForTimeout(250);
  if (opts.outline && (await opts.outline.evaluate((el) => el.closest("dialog") !== null))) {
    // A dialog is in the top layer, above anything added to the page, so the control gets its own outline.
    await opts.outline.evaluate((el) => {
      el.setAttribute("data-help-outline", "");
      Object.assign((el as HTMLElement).style, { outline: "2px solid #1d1c1a", outlineOffset: "3px" });
    });
  } else if (opts.outline) {
    const b = await boxOf(opts.outline);
    await page.evaluate((b) => {
      const el = document.createElement("div");
      el.id = "help-outline";
      Object.assign(el.style, {
        position: "fixed",
        left: `${b.x - 4}px`,
        top: `${b.y - 4}px`,
        width: `${b.width + 8}px`,
        height: `${b.height + 8}px`,
        border: "2px solid #1d1c1a",
        borderRadius: "10px",
        pointerEvents: "none",
        zIndex: "2147483647",
        boxSizing: "border-box",
      });
      document.body.append(el);
    }, b);
  }
  const pad = opts.pad ?? 16;
  const u = union(await Promise.all(regions.map(boxOf)));
  const x = Math.max(0, Math.floor(u.x - pad));
  const y = Math.max(0, Math.floor(u.y - pad));
  const clip = {
    x,
    y,
    width: Math.min(VIEWPORT.width - x, Math.ceil(u.width + pad * 2)),
    height: Math.min(VIEWPORT.height - y, Math.ceil(u.height + pad * 2)),
  };
  const png = await page.screenshot({ clip, type: "png" });
  await page.evaluate(() => {
    document.getElementById("help-outline")?.remove();
    for (const el of document.querySelectorAll<HTMLElement>("[data-help-outline]")) {
      el.style.outline = "";
      el.style.outlineOffset = "";
      el.removeAttribute("data-help-outline");
    }
  });
  await writeWebp(page.context(), file, png);
}

/** Encodes the PNG as WebP in the browser, lowering the quality until it is under MAX_BYTES. */
async function writeWebp(ctx: BrowserContext, file: string, png: Buffer) {
  const tab = await ctx.newPage();
  const out = await tab.evaluate(
    async ({ b64, max }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext("2d")!.drawImage(img, 0, 0);
      let data = "";
      for (const q of [0.9, 0.85, 0.8, 0.72, 0.64, 0.56]) {
        data = canvas.toDataURL("image/webp", q);
        if ((data.length * 3) / 4 < max) break;
      }
      return { data: data.split(",")[1], width: img.naturalWidth, height: img.naturalHeight };
    },
    { b64: png.toString("base64"), max: MAX_BYTES },
  );
  await tab.close();
  const bytes = Buffer.from(out.data, "base64");
  const path = join(ROOT, "public", "help", file);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, bytes);
  sizes[file] = { width: out.width, height: out.height };
  console.log(`  ${file}  ${out.width}x${out.height}  ${Math.round(bytes.length / 1024)} KB`);
}

async function signIn(ctx: BrowserContext) {
  const page = await ctx.newPage();
  await page.goto(`${BASE}/sign-in`, { waitUntil: "networkidle" });
  await page.getByLabel("Email").fill(need("E2E_EMAIL"));
  await page.getByLabel("Password").fill(need("E2E_PASSWORD"));
  await page.getByRole("button", { name: "Sign in with password" }).click();
  await page.waitForURL(/\/w\/|\/start/, { timeout: 60_000 });
  await page.close();
}

async function toast(page: Page, text: string | RegExp) {
  try {
    await page.getByText(text).first().waitFor({ state: "attached", timeout: 20_000 });
  } catch (error) {
    const path = join(tmpdir(), "help-screenshots-failure.png");
    await page.screenshot({ path });
    throw new Error(`"${String(text)}" did not appear. The screen is in ${path}.`, { cause: error });
  }
}

/** Chooses an option in a combobox by typing part of its label. */
async function pick(page: Page, combobox: Locator, label: string) {
  await combobox.click();
  await combobox.fill(label);
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const option = page.getByRole("listbox").getByRole("option", { name: new RegExp(`^${escaped}`) }).first();
  try {
    await option.waitFor({ timeout: 8_000 });
  } catch {
    const names = await page.getByRole("option").allInnerTexts();
    throw new Error(`No option "${label}". Options: ${names.join(" | ")}`);
  }
  await option.click();
}

const PEOPLE = [
  { email: "jordan@example.com", name: "Jordan Example", role: "member", hours: "32", rate: "125" },
  { email: "riley@example.com", name: "Riley Example", role: "manager", hours: "40", rate: "150" },
  { email: "sam@example.com", name: "Sam Example", role: "member", hours: "24", rate: "110" },
];

async function invite(page: Page, p: { email: string; name: string; role: string }, file?: { dialog: string }) {
  await page.getByRole("button", { name: "Invite person" }).first().click();
  const d = page.getByRole("dialog");
  await d.getByLabel("Email").fill(p.email);
  await d.getByLabel("Name").fill(p.name);
  await d.getByLabel("Role").selectOption(p.role);
  if (file) await capture(page, file.dialog, d, { pad: 0 });
  await d.getByRole("button", { name: "Invite person" }).click();
  // Without email the dialog shows the link to send by hand; with email a toast says it went.
  const handOff = page.getByRole("heading", { name: "Send them this link" });
  await handOff.or(page.getByText(`Invited ${p.name}.`)).first().waitFor({ state: "attached", timeout: 20_000 });
  if (await handOff.isVisible()) await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
  await d.waitFor({ state: "detached" });
  await settle(page);
}

async function rowMenu(page: Page, name: string) {
  await page.getByRole("button", { name: `Actions for ${name}` }).click();
}

/** Steps of "Set up the time tracker" that make the clients and projects the other guides use. */
async function setUp(page: Page, shots: boolean) {
  const g = "set-up";
  // Check the workspace settings.
  await open(page, "/settings");
  const workspace = page.locator("section", { has: page.getByRole("heading", { name: "Workspace", exact: true }) });
  await page.getByLabel("Time zone").selectOption("America/New_York");
  await page.getByLabel("Billable target").fill("80");
  await page.getByRole("checkbox", { name: /Notes required/ }).uncheck();
  const save = page.getByRole("button", { name: "Save settings" });
  if (shots) await capture(page, `${g}/01-workspace-settings.webp`, [workspace.getByText("Workspace logo"), page.getByLabel("Week starts on"), save], { pad: 16, outline: save });
  await save.click();
  await toast(page, "Settings saved.");

  // Check the task list.
  await open(page, "/tasks");
  if (shots) {
    const head = page.getByRole("heading", { name: "Tasks", level: 1 });
    const firstTask = page.getByText("Account strategy", { exact: true }).first();
    await capture(page, `${g}/02-tasks.webp`, [head, firstTask, page.getByRole("button", { name: "Add task" })], { outline: page.getByRole("button", { name: "Add task" }) });
  }

  // Add clients.
  for (const [i, c] of [
    ["Example Client A", "example.com"],
    ["Example Client B", "example.org"],
  ].entries()) {
    await open(page, "/clients");
    await page.getByRole("button", { name: "New client" }).first().click();
    const d = page.getByRole("dialog");
    await d.getByLabel("Client name").fill(c[0]);
    await d.getByLabel("Website").fill(c[1]);
    if (shots && i === 0) await capture(page, `${g}/03-new-client.webp`, d, { pad: 0 });
    await d.getByRole("button", { name: "Create client" }).click();
    await toast(page, `Created ${c[0]}.`);
    await d.waitFor({ state: "detached" });
  }

  // Add projects: a retainer that started two months ago, with people and a manager.
  await open(page, "/projects");
  await page.getByRole("button", { name: "New project" }).first().click();
  const d = page.getByRole("dialog");
  await pick(page, d.getByRole("combobox").first(), "Example Client A");
  await d.getByLabel("Project name").fill("Search retainer");
  await d.getByRole("radio", { name: "Retainer" }).click();
  await d.getByLabel("Monthly hours").fill("40");
  await d.getByLabel("Monthly fee").fill("6000");
  await d.getByLabel("Start month").fill(monthFromNow(-2));
  if (shots) await capture(page, `${g}/04-new-project.webp`, [d.getByRole("heading", { name: "New project" }), d.getByLabel("Start month"), d.getByRole("radiogroup")], { pad: 20 });
  await pick(page, d.getByRole("combobox", { name: "Add person" }), "Riley Example");
  await pick(page, d.getByRole("combobox", { name: "Add person" }), "Jordan Example");
  await d.getByRole("switch", { name: "Riley Example manages this project" }).click();
  if (shots) {
    const people = d.getByRole("region", { name: "People" });
    await capture(page, `${g}/05-new-project-people.webp`, people, { outline: d.getByRole("switch", { name: "Riley Example manages this project" }) });
  }
  await d.getByRole("button", { name: "Create project" }).click();
  await toast(page, "Created Example Client A / Search retainer.");
  await d.waitFor({ state: "detached" });
  await open(page, "/projects");
  await page.getByRole("row", { name: /Search retainer/ }).first().click();
  await page.waitForURL(/\/projects\/[0-9a-f-]{36}/, { timeout: 30_000 });
  await settle(page);
  const projectUrl = page.url();

  // A second retainer, so the billing grid has two rows.
  await open(page, "/projects");
  await page.getByRole("button", { name: "New project" }).first().click();
  const d2 = page.getByRole("dialog");
  await pick(page, d2.getByRole("combobox").first(), "Example Client B");
  await d2.getByLabel("Project name").fill("Content retainer");
  await d2.getByLabel("Monthly hours").fill("20");
  await d2.getByLabel("Monthly fee").fill("3500");
  await d2.getByLabel("Start month").fill(monthFromNow(-2));
  await d2.getByRole("button", { name: "Create project" }).click();
  await toast(page, "Created Example Client B / Content retainer.");
  await d2.waitFor({ state: "detached" });

  // Set a project's fee and hours budget: a fixed fee project with a project rate, whose hours
  // budget is the estimate from the fee ($12,000 at $150 an hour is 80 hours).
  await open(page, "/projects");
  await page.getByRole("button", { name: "New project" }).first().click();
  const d3 = page.getByRole("dialog");
  await pick(page, d3.getByRole("combobox").first(), "Example Client B");
  await d3.getByLabel("Project name").fill("Website build");
  await d3.getByRole("radio", { name: "Fixed fee" }).click();
  await d3.getByLabel("Project rate").fill("150");
  await d3.getByLabel("Total fee").fill("12000");
  const use = d3.getByRole("button", { name: "Use 80 hours" });
  await use.waitFor();
  if (shots) {
    const budget = d3.getByRole("region", { name: "Budget, dates and rate" });
    await capture(page, `${g}/13-project-budget.webp`, budget, { outline: use });
  }
  await use.click();
  await d3.getByLabel("Start date").fill(dayFromNow(-14));
  await d3.getByLabel("End date").fill(dayFromNow(60));
  await d3.getByRole("button", { name: "Create project" }).click();
  await toast(page, "Created Example Client B / Website build.");
  await d3.waitFor({ state: "detached" });

  // Record contracts.
  await page.goto(`${projectUrl}`, { waitUntil: "networkidle" });
  await quiet(page);
  await page.getByRole("tab", { name: "Contract" }).click();
  await page.getByRole("button", { name: "Add contract" }).first().click();
  const c = page.getByRole("dialog");
  const end = new Date();
  end.setMonth(end.getMonth() + 4, 0);
  await c.getByLabel("End date").fill(end.toISOString().slice(0, 10));
  await c.getByLabel("Renewal").selectOption({ label: "Renews automatically" });
  await c.getByLabel("Notice period").fill("30");
  await c.getByLabel("Responsible person").selectOption({ label: "Riley Example" });
  if (shots) await capture(page, `${g}/06-contract.webp`, c, { pad: 0 });
  await c.getByRole("button", { name: "Add contract" }).click();
  await c.waitFor({ state: "detached" });

  // Choose when renewal notices arrive.
  await open(page, "/settings");
  const notices = page.locator("section", { has: page.getByRole("heading", { name: "Notices", exact: true }) });
  // The email delivery line names this installation's sender, so the picture stops above it.
  if (shots) {
    const first = notices.getByRole("heading", { name: "Notices", exact: true });
    const label = (text: string) => notices.locator("label").filter({ hasText: text });
    const switchRow = notices.getByText("Managers also receive notices for projects they manage");
    await capture(page, `${g}/07-notices.webp`, [first, label("The day a contract renews automatically"), switchRow], { pad: 16, outline: label("30 days before the notice deadline") });
  }
  await page.getByRole("button", { name: "Save notices" }).click();
  await toast(page, "Notice settings saved.");

  // Add holidays.
  const year = new Date().getFullYear() + 1;
  const holidays = page.locator("section", { has: page.getByRole("heading", { name: "Holidays", exact: true }) });
  await holidays.getByLabel("Year").selectOption(String(year));
  const federal = holidays.getByRole("button", { name: `Add ${year} United States federal holidays` });
  if (shots) await capture(page, `${g}/08-holidays.webp`, [holidays.getByLabel("Year"), holidays.getByRole("button", { name: "Add holiday" })], { pad: 16, outline: federal });
  await federal.click();
  await toast(page, new RegExp(`federal holidays for ${year}`));
  await holidays.getByLabel("Date").fill(`${year}-11-26`);
  await holidays.getByLabel("Name").fill("Day after Thanksgiving");
  await holidays.getByRole("button", { name: "Add holiday" }).click();
  await toast(page, "Added Day after Thanksgiving.");

  // Enter what you billed each month.
  await open(page, "/reports/billing");
  const cellName = new RegExp(`^Example Client A, Search retainer, ${monthName(monthFromNow(-1))}`);
  const cell = page.getByRole("gridcell", { name: cellName });
  await cell.click();
  await page.keyboard.type("5800");
  await page.keyboard.press("Enter");
  await settle(page);
  if (shots) {
    const grid = page.getByRole("grid", { name: "Amounts billed by project and month" });
    await capture(page, `${g}/09-billing.webp`, [page.getByRole("heading", { name: "Billing", level: 1 }), grid], { pad: 16 });
  }

  // Find the right report.
  if (shots) {
    const tabs = page.getByRole("navigation", { name: "Reports" });
    await capture(page, `${g}/10-reports.webp`, tabs, { pad: 12 });
  }

  // Close a month: last month.
  await open(page, "/settings");
  const last = monthName(monthFromNow(-1));
  const months = page.locator("section", { has: page.getByRole("heading", { name: "Closed months", exact: true }) });
  const lock = months.getByRole("button", { name: `Close ${last}` });
  if (shots) await capture(page, `${g}/11-close-month.webp`, [months.getByText(monthName(monthFromNow(0)), { exact: true }), months.getByText(monthName(monthFromNow(-2)), { exact: true }), lock], { pad: 16, outline: lock });
  await lock.click();
  await toast(page, `Closed ${last}.`);
  await months.getByText(/^Closed/).first().waitFor();

  // Download all your data.
  const exportSection = page.locator("section", { has: page.getByRole("heading", { name: "Data export", exact: true }) });
  const link = exportSection.getByRole("link", { name: "Download all data" });
  if (shots) await capture(page, `${g}/12-download.webp`, [exportSection.getByText(/^Clients, projects/), link], { pad: 16, outline: link });
  const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
  if (!download.suggestedFilename().endsWith(".zip")) throw new Error(`The export is ${download.suggestedFilename()}, not a ZIP file.`);
  await download.cancel().catch(() => {});

  return { projectUrl };
}

async function addYourTeam(page: Page, projectUrl: string, shots: boolean) {
  const g = "add-your-team";
  // Invite people by email.
  await open(page, "/team");
  if (shots) {
    await capture(page, `${g}/01-invite-person.webp`, [page.getByRole("button", { name: "Previous week" }), page.getByRole("link", { name: "Help: Add your team" })], { outline: page.getByRole("button", { name: "Invite person" }) });
  }
  await invite(page, { email: "casey@example.com", name: "Casey Example", role: "member" }, shots ? { dialog: `${g}/02-invite-dialog.webp` } : undefined);
  if (shots) {
    const table = page.getByRole("table", { name: "People" });
    await capture(page, `${g}/03-invited.webp`, table, { outline: page.getByRole("row", { name: /Casey Example/ }) });
  }

  // Let people at your email domain join.
  await open(page, "/settings");
  const joining = page.locator("section", { has: page.getByRole("heading", { name: "Automatic joining", exact: true }) });
  const add = joining.getByRole("button", { name: /^Let people at .+ join automatically$/ });
  if (shots) await capture(page, `${g}/04-automatic-joining.webp`, [joining.getByText(/^No domains/), add], { pad: 16, outline: add });
  await add.click();
  await toast(page, /can now join\./);

  // Set weekly hours and rates.
  await open(page, "/team");
  for (const p of PEOPLE) {
    await rowMenu(page, p.name);
    if (shots && p === PEOPLE[0]) {
      const menu = page.getByRole("menu");
      await capture(page, `${g}/05-row-menu.webp`, [page.getByRole("row", { name: new RegExp(p.name) }).getByRole("cell").nth(2), menu], { outline: menu.getByRole("menuitem", { name: "Edit" }), pad: 12, keepFocus: true });
    }
    await page.getByRole("menuitem", { name: "Edit" }).click();
    const d = page.getByRole("dialog");
    await d.getByLabel("Hours a week").fill(p.hours);
    if (shots && p === PEOPLE[0]) await capture(page, `${g}/06-edit-person.webp`, d, { pad: 0, outline: d.getByLabel("Hours a week") });
    await d.getByRole("button", { name: "Save" }).click();
    await toast(page, "Person saved.");
    await d.waitFor({ state: "detached" });
    await rowMenu(page, p.name);
    await page.getByRole("menuitem", { name: "Rates" }).click();
    const r = page.getByRole("dialog");
    await r.getByLabel("Amount per hour").fill(p.rate);
    if (shots && p === PEOPLE[0]) await capture(page, `${g}/07-rates.webp`, r, { pad: 0, outline: r.getByLabel("Amount per hour") });
    await r.getByRole("button", { name: "Add rate" }).click();
    await toast(page, "Billable rate added.");
    await r.getByText("Current").first().waitFor();
    await r.getByRole("button", { name: "Close" }).first().click();
    await r.waitFor({ state: "detached" });
  }

  // Put people on projects.
  await page.goto(projectUrl, { waitUntil: "networkidle" });
  await quiet(page);
  await page.getByRole("tab", { name: /^People/ }).click();
  await page.getByLabel("Person to assign").selectOption({ label: "Sam Example" });
  const assign = page.getByRole("button", { name: "Assign person" });
  if (shots) await capture(page, `${g}/08-assign-person.webp`, [page.getByRole("table", { name: "People on this project" }), page.getByLabel("Person to assign")], { outline: assign });
  await assign.click();
  await toast(page, "Assigned Sam Example.");

  // Put a whole team on a project.
  await open(page, "/team");
  await page.getByRole("tab", { name: /^Teams/ }).click();
  await page.getByRole("button", { name: "New team" }).first().click();
  const t = page.getByRole("dialog");
  await t.getByLabel("Name").fill("Content");
  await t.getByRole("button", { name: "Create team" }).click();
  await t.waitFor({ state: "detached" });
  await settle(page);
  await page.getByRole("button", { name: "Add people" }).first().click();
  const ap = page.getByRole("dialog");
  await ap.getByRole("checkbox", { name: /Sam Example/ }).check();
  await ap.getByRole("checkbox", { name: /Casey Example/ }).check();
  if (shots) await capture(page, `${g}/09-add-people.webp`, ap, { pad: 0, outline: ap.getByRole("button", { name: "Add 2 people" }) });
  await ap.getByRole("button", { name: "Add 2 people" }).click();
  await toast(page, "2 people added.");
  await page.goto(projectUrl, { waitUntil: "networkidle" });
  await quiet(page);
  await page.getByRole("tab", { name: /^People/ }).click();
  await page.getByLabel("Team to add").selectOption({ label: "Content, 2 people" });
  const addTeam = page.getByRole("button", { name: "Add team" });
  if (shots) await capture(page, `${g}/10-add-team.webp`, [page.getByLabel("Person to assign"), page.getByLabel("Team to add"), addTeam], { outline: addTeam, pad: 20 });
  await addTeam.click();
  await toast(page, "Content added. Its people can log time here.");

  // A new person's first day: the sign-in page, signed out.
  const out = await page.context().browser()!.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2, colorScheme: "light" });
  const sp = await out.newPage();
  await sp.goto(`${BASE}/sign-in`, { waitUntil: "networkidle" });
  await quiet(sp);
  await sp.addStyleTag({ content: `form[aria-label="Development sign-in"] { display: none !important; }` });
  await settle(sp);
  if (shots) {
    const google = sp.getByRole("button", { name: "Continue with Google" });
    await capture(sp, `${g}/11-sign-in.webp`, [sp.getByRole("heading", { name: "Sign in" }), google], { outline: google, pad: 32 });
  }
  await out.close();

  // Log time on the week calendar, from the row above it.
  await open(page, "/time");
  const quick = page.getByRole("form", { name: "Quick entry" });
  await pick(page, quick.getByRole("combobox", { name: "Project" }), "Search retainer");
  await pick(page, quick.getByRole("combobox", { name: "Task" }), "Content writing");
  await quick.getByLabel("Duration").fill("1:30");
  const addTo = quick.getByRole("button", { name: /^Add to / });
  if (shots) await capture(page, `${g}/12-log-time.webp`, quick, { outline: addTo, pad: 12 });

  // Start the timer from the same row.
  const play = page.getByRole("button", { name: /^Start timer for Search retainer/ });
  if (shots) await capture(page, `${g}/13-timer.webp`, [page.getByRole("link", { name: /, Time$/ }), play], { outline: play, pad: 12 });
  await play.click();
  const stop = page.getByRole("button", { name: "Stop timer" }).first();
  await stop.waitFor({ timeout: 20_000 });
  await page.waitForTimeout(61_000);
  await stop.click();
  await toast(page, /^Logged \d+:\d\d to Search retainer\.$/);
  await settle(page);

  await addTo.click();
  await toast(page, /Added|entry/i).catch(() => {});
  await settle(page);

  const connect = page.getByRole("button", { name: "Connect Google Calendar" }).or(page.getByRole("link", { name: "Connect Google Calendar" })).first();
  if (await connect.count()) {
    if (shots) await capture(page, `${g}/14-connect-calendar.webp`, [connect, page.getByRole("button", { name: /New entry/ })], { outline: connect, pad: 12 });
  } else {
    console.log("  Google Calendar is not set up on this server: 14-connect-calendar.webp was not taken.");
  }
}

/** Every step of "Move from Harvest" after the token, in a second empty workspace, against the fake account. */
async function moveFromHarvest(page: Page) {
  const g = "move-from-harvest";
  const base = `${BASE}/w/${HARVEST_SLUG}`;
  await page.goto(`${BASE}/start`, { waitUntil: "networkidle" });
  await page.getByLabel("Workspace name").fill("Example Agency");
  await page.getByLabel("Web address").fill(HARVEST_SLUG);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.waitForURL(new RegExp(`/w/${HARVEST_SLUG}/`), { timeout: 60_000 });

  // Connect to Harvest.
  await page.goto(`${base}/settings`, { waitUntil: "networkidle" });
  await quiet(page);
  const section = page.locator("section", { has: page.getByRole("heading", { name: "Import", exact: true }) });
  const link = section.getByRole("link", { name: "Import from Harvest" });
  await capture(page, `${g}/01-settings-import.webp`, [section.getByText(/^Bring clients/), link], { outline: link });
  await link.click();
  await page.waitForURL(/\/settings\/import/);
  await quiet(page);
  await settle(page);
  await page.getByLabel("Account ID").fill("123456");
  await page.getByLabel("Personal access token").fill("fake-admin-small");
  const check = page.getByRole("button", { name: "Check connection" });
  await capture(page, `${g}/02-connect.webp`, page.locator("#step-1"), { outline: check, pad: 8 });
  await check.click();
  await page.getByText(/^Connected/).first().waitFor({ timeout: 60_000 });

  // Check what will be imported.
  await page.getByRole("button", { name: "Preview import" }).click();
  await page.getByRole("button", { name: "Preview again" }).waitFor({ timeout: 180_000 });
  await settle(page);
  const step2 = page.locator("#step-2");
  await capture(page, `${g}/03-preview.webp`, [step2.locator("dl").first(), step2.getByText("Hours per year")], { pad: 16 });

  // Import.
  await page.getByRole("button", { name: "Start import" }).click();
  await page.getByText("Harvest compared with this workspace").waitFor({ timeout: 280_000 });
  await settle(page);
  const step3 = page.locator("#step-3");
  await capture(page, `${g}/04-compare.webp`, [step3.getByText("Harvest compared with this workspace"), step3.locator("table")], { pad: 16 });

  // Match Harvest tasks to the standard task list.
  const step4 = page.locator("#step-4");
  const rows = step4.locator("tbody tr");
  await capture(page, `${g}/05-map-tasks.webp`, [step4.locator("thead"), rows.nth(3)], { pad: 16 });
  await step4.getByRole("button", { name: "Apply task mapping" }).click();
  await step4.getByText(/^Task mapping applied/).waitFor({ timeout: 120_000 });
  await settle(page);
  const applied = step4.getByText(/^Task mapping applied/).locator("xpath=..");
  await capture(page, `${g}/06-mapping-applied.webp`, applied, { pad: 12, outline: step4.getByRole("button", { name: "Undo task mapping" }) });

  // Next steps.
  await capture(page, `${g}/07-next-steps.webp`, page.locator("#step-5").locator("ul").first(), { pad: 16 });

  // Add what Harvest does not have: a monthly fee on an imported retainer.
  await page.goto(`${base}/projects`, { waitUntil: "networkidle" });
  await page.getByRole("row").filter({ hasText: "Retainer" }).first().click();
  await page.waitForURL(/\/projects\/[0-9a-f-]{36}/);
  await page.getByRole("tab", { name: /^Terms/ }).click();
  await page.getByRole("button", { name: "Edit terms" }).click();
  const terms = page.getByRole("dialog");
  await terms.getByLabel("Monthly fee").fill("4000");
  await terms.getByRole("button", { name: "Save terms" }).click();
  await terms.waitFor({ state: "detached" });
  await page.getByRole("cell", { name: "$4,000.00" }).first().waitFor();
}

/** Turns one module on in Settings, Modules, and captures the section for the guide. */
async function moduleOn(page: Page, label: "Invoices" | "Estimates" | "Expenses", file: string | null) {
  await open(page, "/settings");
  const section = page.locator("section", { has: page.getByRole("heading", { name: "Modules", exact: true }) });
  const sw = section.getByRole("switch", { name: label, exact: true });
  if ((await sw.getAttribute("aria-checked")) !== "true") {
    await sw.click();
    await toast(page, `${label} on.`);
  }
  if (file) await capture(page, file, section, { outline: sw });
}

/** Last month's billable time on Search retainer for the owner, at $150 an hour, so an invoice can be made from it. */
async function seedInvoiceTime(sql: postgres.Sql) {
  const [ws] = await sql<{ id: string }[]>`select id from public.workspaces where slug = ${SLUG}`;
  const [me] = await sql<{ id: string }[]>`select m.id from public.members m where m.workspace_id = ${ws.id} and m.role = 'owner' limit 1`;
  const [proj] = await sql<{ id: string }[]>`select id from public.projects where workspace_id = ${ws.id} and name = 'Search retainer'`;
  const tasks = await sql<{ id: string }[]>`select t.id from public.project_tasks pt join public.tasks t on t.id = pt.task_id where pt.project_id = ${proj.id} and t.archived_at is null order by t.name limit 3`;
  await sql`insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from) values (${ws.id}, ${me.id}, 'billable', 15000, '2000-01-01') on conflict (member_id, kind, effective_from) do update set cents = 15000`;
  const last = monthFromNow(-1);
  // "Set up" closes last month; the sample time goes in with the month open, then it is closed again.
  const locks = await sql<{ locked_by: string | null }[]>`delete from public.month_locks where workspace_id = ${ws.id} and month = ${`${last}-01`} returning locked_by`;
  const days = [3, 4, 8, 11, 15, 18, 22, 25];
  for (const [i, d] of days.entries()) {
    await sql`insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes, note, billable)
      values (${ws.id}, ${me.id}, ${proj.id}, ${tasks[i % tasks.length].id}, ${`${last}-${String(d).padStart(2, "0")}`}, ${[90, 120, 60, 150, 105, 75, 135, 90][i]}, 'Keyword and page work', true)`;
  }
  if (locks.length) await sql`insert into public.month_locks (workspace_id, month, locked_by) values (${ws.id}, ${`${last}-01`}, ${locks[0].locked_by})`;
}

async function sendAnInvoice(page: Page, sql: postgres.Sql) {
  const g = "send-an-invoice";
  await moduleOn(page, "Invoices", `${g}/01-modules.webp`);
  await open(page, "/settings/billing");
  await page.getByLabel("Address").fill("100 Example Street\nSpringfield, IL 62701");
  await page.getByRole("button", { name: "Save header" }).click();
  await toast(page, "Settings saved.");
  await page.getByLabel("Instructions").fill("Pay by bank transfer to Example Bank, account 000000000. Put the invoice number in the reference.");
  await page.getByRole("button", { name: "Save instructions" }).click();
  await toast(page, "Settings saved.");

  // The billing contact.
  await open(page, "/clients");
  await rowMenu(page, "Example Client A");
  await page.getByRole("menuitem", { name: "Contacts" }).click();
  await page.waitForURL(/\/clients\/[0-9a-f-]+$/);
  await page.getByRole("button", { name: "Add contact" }).click();
  const d = page.getByRole("dialog");
  await d.getByLabel("Name").fill("Pat Example");
  await d.getByLabel("Email").fill("pat@example.com");
  await d.getByLabel("Title").fill("Accounts payable");
  await capture(page, `${g}/02-contact.webp`, d, { pad: 0 });
  await d.getByRole("button", { name: "Add contact" }).click();
  await d.waitFor({ state: "detached" });

  // From tracked time.
  await seedInvoiceTime(sql);
  await open(page, "/invoices/new");
  await pick(page, page.getByRole("combobox").first(), "Example Client A");
  await page.getByLabel("Time", { exact: true }).selectOption("task");
  const panel = page.locator("section").filter({ has: page.getByRole("button", { name: "Preview lines" }) });
  await capture(page, `${g}/03-from-time.webp`, panel, { outline: page.getByRole("checkbox", { name: "Search retainer" }) });
  await page.getByRole("button", { name: "Preview lines" }).click();
  await page.getByRole("table").waitFor();
  await capture(page, `${g}/04-preview.webp`, [page.getByRole("button", { name: "Preview lines" }), page.getByRole("table")], { outline: page.getByRole("button", { name: "Create invoice" }) });
  await page.getByRole("button", { name: "Create invoice" }).click();
  await page.waitForURL(/\/invoices\/[0-9a-f-]+$/, { timeout: 30_000 });
  await settle(page);
  await capture(page, `${g}/05-draft.webp`, page.locator("main"), { pad: 0 });

  // Send.
  await page.getByRole("button", { name: "Send invoice" }).click();
  const send = page.getByRole("dialog");
  await capture(page, `${g}/06-send.webp`, send, { pad: 0 });
  await send.getByRole("button", { name: "Send invoice" }).click();
  await toast(page, /Invoice sent to/);

  // Payment.
  await page.getByRole("button", { name: "Record payment" }).click();
  const pay = page.getByRole("dialog");
  await capture(page, `${g}/07-payment.webp`, pay, { pad: 0 });
  await pay.getByRole("button", { name: "Record payment" }).click();
  await toast(page, "Payment recorded.");
}

async function sendAnEstimate(page: Page, sql: postgres.Sql) {
  const g = "send-an-estimate";
  await moduleOn(page, "Estimates", `${g}/01-modules.webp`);
  await open(page, "/estimates");
  await page.getByRole("button", { name: "New estimate" }).first().click();
  const d = page.getByRole("dialog");
  await pick(page, d.getByRole("combobox").first(), "Example Client A");
  await d.getByRole("button", { name: "Create estimate" }).click();
  await page.waitForURL(/\/estimates\/[0-9a-f-]+$/, { timeout: 30_000 });
  await settle(page);
  await page.getByLabel("Subject").fill("Content audit and plan");
  await page.getByRole("button", { name: "Add line" }).click();
  await page.getByLabel("Line 1 description").fill("Content audit of 120 pages");
  await page.getByLabel("Line 1 quantity").fill("1");
  await page.getByLabel("Line 1 unit price").fill("4800");
  await page.getByRole("button", { name: "Add line" }).click();
  await page.getByLabel("Line 2 description").fill("Six-month content plan");
  await page.getByLabel("Line 2 quantity").fill("1");
  await page.getByLabel("Line 2 unit price").fill("3200");
  await capture(page, `${g}/02-lines.webp`, page.getByRole("article"), { pad: 0 });
  await page.getByRole("button", { name: "Save changes" }).click();
  await toast(page, /saved/i);
  await page.getByRole("button", { name: "Send estimate" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Send estimate" }).click();
  await toast(page, /Estimate sent to/);

  // The client's page, through the estimate's link.
  const id = page.url().split("/").pop()!;
  const [row] = await sql<{ public_token: string }[]>`select public_token from public.estimates where id = ${id}`;
  const client = await page.context().newPage();
  await client.goto(`${BASE}/estimate/${row.public_token}`, { waitUntil: "networkidle" });
  await quiet(client);
  await client.getByLabel("Your name").fill("Pat Example");
  await capture(client, `${g}/03-public.webp`, client.locator("main"), { pad: 0, outline: client.getByRole("button", { name: "Accept estimate" }) });
  await client.getByRole("button", { name: "Accept estimate" }).click();
  await client.getByText(/Accepted by Pat Example/).waitFor();
  await client.close();

  // Convert, with a project.
  await page.reload({ waitUntil: "networkidle" });
  await quiet(page);
  await page.getByRole("button", { name: "Create invoice" }).first().click();
  const conv = page.getByRole("dialog");
  await conv.getByRole("switch", { name: "Also create a fixed-fee project" }).click();
  await conv.getByLabel("Hours budget").fill("50");
  await capture(page, `${g}/04-convert.webp`, conv, { pad: 0 });
  await conv.getByRole("button", { name: "Create invoice" }).click();
  await page.waitForURL(/\/invoices\/[0-9a-f-]+$/, { timeout: 30_000 });
}

async function trackExpenses(page: Page) {
  const g = "track-expenses";
  await moduleOn(page, "Expenses", `${g}/01-modules.webp`);
  await open(page, "/expenses");
  await page.getByRole("button", { name: "Add expense" }).first().click();
  const d = page.getByRole("dialog");
  await pick(page, d.getByRole("combobox").first(), "Search retainer");
  await d.getByLabel("Expense category").selectOption({ label: "Travel" });
  await d.getByLabel("Amount").fill("186.40");
  await d.getByLabel("Notes").fill("Train to the client workshop");
  await capture(page, `${g}/02-dialog.webp`, d, { pad: 0 });
  await d.getByRole("button", { name: "Add expense" }).click();
  await d.waitFor({ state: "detached" });
  await settle(page);
  await capture(page, `${g}/03-list.webp`, page.locator("main"), { pad: 0 });
}

async function main() {
  if (process.env.RESEND_API_KEY?.trim() && process.env.EMAIL_DRY_RUN?.trim() !== "1") {
    throw new Error("Set EMAIL_DRY_RUN=1 in .env.local (the dev server reads it too), or remove RESEND_API_KEY: inviting would email example.com addresses.");
  }
  const sql = postgres(need("DATABASE_URL"), { max: 1 });
  const email = need("E2E_EMAIL");
  need("E2E_PASSWORD");
  const stateDir = mkdtempSync(join(tmpdir(), "help-screenshots-"));
  let addedCreator = false;

  const dropWorkspace = async () => {
    const rows = await sql<{ id: string }[]>`select id from public.workspaces where slug in (${SLUG}, ${HARVEST_SLUG})`;
    for (const r of rows) await sql`select app.execute_workspace_deletion(${r.id}::uuid)`;
  };

  const browser = await chromium.launch();
  try {
    const [{ mode }] = await sql<{ mode: string }[]>`select coalesce((select workspace_creation from app.install_settings where id), 'open') as mode`;
    if (mode === "invite") {
      const r = await sql`insert into app.workspace_creators (email) values (${email}) on conflict do nothing returning email`;
      addedCreator = r.length > 0;
    }
    await dropWorkspace();

    const ctx = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2, colorScheme: "light", acceptDownloads: true });
    await signIn(ctx);
    await ctx.storageState({ path: join(stateDir, "state.json") });
    const page = await ctx.newPage();
    page.setDefaultTimeout(20_000);

    // The workspace, as a new owner creates it.
    await page.goto(`${BASE}/start`, { waitUntil: "networkidle" });
    await page.getByLabel("Workspace name").fill("Example Agency");
    await page.getByLabel("Web address").fill(SLUG);
    await page.getByRole("button", { name: "Create workspace" }).click();
    await page.waitForURL(new RegExp(`/w/${SLUG}/`), { timeout: 60_000 });

    // The owner's name in this workspace, and the people the guides show. Invented, at example.com.
    await open(page, "/team");
    await page.getByRole("button", { name: /^Actions for / }).first().click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    const me = page.getByRole("dialog");
    await me.getByLabel("Name").fill("Alex Example");
    await me.getByRole("button", { name: "Save" }).click();
    await me.waitFor({ state: "detached" });
    for (const p of PEOPLE) await invite(page, p);

    if (wanted("move-from-harvest")) {
      const fake = await fetch(new URL("users/me", FAKE_HARVEST), { headers: { Authorization: "Bearer fake-admin-small", "Harvest-Account-Id": "123456" } }).catch(() => null);
      if (fake?.ok) {
        console.log("Move from Harvest");
        await moveFromHarvest(page);
      } else {
        console.log(`Move from Harvest: skipped, the fake Harvest API does not answer at ${FAKE_HARVEST}.`);
      }
    }

    console.log("Set up the time tracker");
    const { projectUrl } = await setUp(page, wanted("set-up"));
    if (wanted("add-your-team")) {
      console.log("Add your team");
      await addYourTeam(page, projectUrl, true);
    }
    if (wanted("send-an-invoice") || wanted("send-an-estimate")) {
      console.log("Send an invoice");
      await sendAnInvoice(page, sql);
    }
    if (wanted("send-an-estimate")) {
      console.log("Send an estimate");
      await sendAnEstimate(page, sql).catch(async (e: unknown) => {
        // Where it stopped, in the system's temporary folder, for the person running the script.
        const file = join(tmpdir(), "help-screenshots-error.png");
        await page.screenshot({ path: file }).catch(() => undefined);
        console.log(`Stopped in Send an estimate; the page is in ${file}.`);
        throw e;
      });
    }
    if (wanted("track-expenses")) {
      console.log("Track expenses");
      await trackExpenses(page);
    }
  } finally {
    await browser.close();
    await dropWorkspace();
    if (addedCreator) await sql`delete from app.workspace_creators where lower(email::text) = lower(${email})`;
    const [left] = await sql<{ n: number }[]>`select count(*)::int as n from public.workspaces where slug in (${SLUG}, ${HARVEST_SLUG})`;
    console.log(`Workspaces left with the web addresses ${SLUG} and ${HARVEST_SLUG}: ${left.n}.`);
    await sql.end();
    rmSync(stateDir, { recursive: true, force: true });
  }

  // Merge with the sizes already recorded, so a run for one guide keeps the others.
  const { HELP_IMAGES } = await import("../src/app/help/_content/images");
  const all = { ...HELP_IMAGES, ...sizes };
  const lines = Object.keys(all)
    .sort()
    .map((k) => `  "${k}": { width: ${all[k].width}, height: ${all[k].height} },`);
  writeFileSync(
    join(ROOT, "src/app/help/_content/images.ts"),
    `// Written by scripts/help-screenshots.ts. Do not edit by hand: run the script again.\n// The pixel size of each screenshot under public/help, so the pages reserve the space before it loads.\n\nexport const HELP_IMAGES: Record<string, { width: number; height: number }> = {\n${lines.join("\n")}\n};\n`,
  );
  console.log(`Wrote ${Object.keys(sizes).length} screenshots.`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
