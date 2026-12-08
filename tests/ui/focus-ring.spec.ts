import { expect, test, type Locator } from "@playwright/test";
import { MASTER, generateOnce, makeDataDir, removeDir, startServer, type TestServer } from "./helpers";

const ringWidth = (loc: Locator) => loc.evaluate((el) => (getComputedStyle(el).outlineStyle === "none" ? 0 : parseFloat(getComputedStyle(el).outlineWidth)));

test.describe("focus ring follows input modality", () => {
  let dataDir = "";
  let server: TestServer | undefined;

  test.beforeEach(async () => {
    dataDir = makeDataDir("focus-ring");
    server = await startServer(dataDir);
    await generateOnce("team", dataDir);
  });

  test.afterEach(async () => {
    await server?.stop();
    removeDir(dataDir);
  });

  test("mouse leaves no ring, Tab shows one", async ({ page }) => {
    await page.goto(server!.origin);
    await expect(page.locator(MASTER)).toBeVisible();

    const select = page.locator('select[name="project"]');
    await select.click();
    await page.keyboard.press("Escape");
    await expect(select).toBeFocused();
    expect(await ringWidth(select)).toBe(0);
    expect(await page.evaluate(() => document.documentElement.dataset.input)).toBe("pointer");

    const toggle = page.locator('[data-testid="color-toggle"]');
    await toggle.click();
    expect(await ringWidth(toggle)).toBe(0);

    await toggle.focus();
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.documentElement.dataset.input)).toBe("keyboard");
    expect(await ringWidth(page.locator(":focus"))).toBeGreaterThanOrEqual(2);

    await select.click();
    await page.keyboard.press("Escape");
    expect(await ringWidth(select)).toBe(0);
  });

  test("letter shortcuts do not bring the ring back", async ({ page }) => {
    await page.goto(server!.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    await page.locator('[data-testid="view-toggle"]').click();
    await page.keyboard.press("m");
    await page.keyboard.press("Enter");
    expect(await ringWidth(page.locator(":focus"))).toBe(0);
  });

  test("shortcuts work after choosing in a select with the mouse", async ({ page }) => {
    await page.goto(server!.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    const select = page.locator('select[name="session"]');
    await select.click();
    await page.keyboard.press("Escape");
    const values = await select.locator("option").evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value));
    await select.selectOption(values[values.length - 1]!);
    await expect(select).not.toBeFocused();
    const color = page.locator('[data-testid="color-toggle"]');
    const before = (await color.getAttribute("data-mode")) ?? "";
    await page.keyboard.press("c");
    await expect(color).not.toHaveAttribute("data-mode", before);
  });

  test("keyboard operation of a select keeps focus and ring", async ({ page }) => {
    await page.goto(server!.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    const select = page.locator('select[name="session"]');
    await select.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(select).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(select).toBeFocused();
    expect(await ringWidth(select)).toBeGreaterThanOrEqual(2);
  });
});
