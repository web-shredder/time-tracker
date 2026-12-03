// The project picker's open list is not clipped by a panel that scrolls around its field, such as
// the calendar's Log time panel. Runs against the UI kit page of a development server (pnpm dev);
// no sign-in.
//
//   pnpm exec playwright test tests/e2e/combobox.spec.ts
import { expect, test } from "@playwright/test";

test("the open list shows whole outside a panel that scrolls, and an option can be chosen", async ({ page }) => {
  await page.goto("/dev/ui");
  const input = page.locator("#demo-combobox-clipped");
  await input.scrollIntoViewIfNeeded();
  await input.click();
  const list = page.locator("#demo-combobox-clipped-list");
  await expect(list).toBeVisible();

  // Each option is the element under its own center: nothing covers or clips it. A long list
  // scrolls inside itself, so each option is first scrolled into the list's own view.
  const covered = await list.getByRole("option").evaluateAll((options) =>
    options
      .filter((o) => {
        o.scrollIntoView({ block: "nearest" });
        const r = o.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !hit || !o.contains(hit);
      })
      .map((o) => o.textContent),
  );
  expect(covered).toEqual([]);

  // The list is inside the viewport and next to its field.
  const box = (await list.boundingBox())!;
  const field = (await input.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  expect(Math.min(Math.abs(box.y - (field.y + field.height)), Math.abs(field.y - (box.y + box.height)))).toBeLessThan(20);

  const last = list.getByRole("option").last();
  const label = (await last.textContent())!;
  await last.click();
  await expect(input).toHaveValue(label);
});

test("the open list follows its field when the page scrolls", async ({ page }) => {
  await page.goto("/dev/ui");
  const input = page.locator("#demo-combobox-clipped");
  await input.scrollIntoViewIfNeeded();
  await input.click();
  const list = page.locator("#demo-combobox-clipped-list");
  await expect(list).toBeVisible();
  const gap = async () => {
    const box = (await list.boundingBox())!;
    const field = (await input.boundingBox())!;
    return Math.round(box.y - field.y);
  };
  // The list's opening animation moves it 4px; measure after it ends.
  await page.waitForTimeout(400);
  const before = await gap();
  await page.mouse.move(8, 8);
  await page.mouse.wheel(0, 60);
  await page.waitForTimeout(200);
  expect(await gap()).toBe(before);
});
