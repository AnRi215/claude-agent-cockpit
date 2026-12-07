import { expect, test, type Page } from "@playwright/test";
import { MASTER, STRIP, TILE, generateOnce, makeDataDir, removeDir, shot, startServer, type TestServer } from "./helpers";

const FINISHED_STRIP = `${STRIP}[data-status="done"], ${STRIP}[data-status="failed"]`;

test.describe("collapse", () => {
  let dataDir = "";
  let server: TestServer | undefined;

  test.beforeEach(async () => {
    dataDir = makeDataDir("collapse");
    server = await startServer(dataDir);
  });

  test.afterEach(async () => {
    await server?.stop();
    removeDir(dataDir);
  });

  async function open(page: Page): Promise<string> {
    await generateOnce("team", dataDir);
    await page.goto(server!.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    const strip = page.locator(FINISHED_STRIP).first();
    await expect(strip).toBeVisible();
    return (await strip.getAttribute("data-agent-id")) as string;
  }

  test("click expands a finished strip into a tile, the close button collapses it", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    const id = await open(page);
    await expect(page.locator(`${TILE}[data-agent-id="${id}"]`)).toHaveCount(0);
    await page.screenshot({ path: shot("collapse-strip.png") });
    await page.locator(`${STRIP}[data-agent-id="${id}"]`).click();
    const tile = page.locator(`${TILE}[data-agent-id="${id}"]`);
    await expect(tile).toBeVisible();
    await expect(page.locator(`${STRIP}[data-agent-id="${id}"]`)).toHaveCount(0);
    await page.waitForTimeout(500);
    await page.screenshot({ path: shot("collapse-expanded.png") });
    await tile.locator(".tile-title").click();
    await page.waitForTimeout(400);
    await expect(tile, "a title click does not close").toBeVisible();
    await tile.getByRole("button", { name: "Schließen" }).click();
    await expect(page.locator(`${STRIP}[data-agent-id="${id}"]`)).toBeVisible();
    await expect(tile).toHaveCount(0);
    await context.close();
  });

  test("a reopened card takes the first unpinned slot, the latest one first, with and without a pin", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    await open(page);
    await page.keyboard.press("m");
    const LANE = '[data-testid="agent-lane"]';
    const slotX = async () => ((await page.locator(LANE).boundingBox()) as { x: number }).x;
    const xOf = async (id: string) => ((await page.locator(`${TILE}[data-agent-id="${id}"]`).boundingBox()) as { x: number }).x;
    const ids = await page.locator(FINISHED_STRIP).evaluateAll((els) => els.map((e) => e.getAttribute("data-agent-id") as string));
    expect(ids.length).toBeGreaterThanOrEqual(2);
    const [first, second] = ids as [string, string];
    await page.locator(`${STRIP}[data-agent-id="${first}"]`).click();
    await expect(page.locator(`${TILE}[data-agent-id="${first}"]`)).toBeVisible();
    await expect.poll(async () => Math.abs((await xOf(first)) - (await slotX()))).toBeLessThanOrEqual(1);
    await page.locator(`${STRIP}[data-agent-id="${second}"]`).click();
    await expect(page.locator(`${TILE}[data-agent-id="${second}"]`)).toBeVisible();
    await expect.poll(async () => Math.abs((await xOf(second)) - (await slotX()))).toBeLessThanOrEqual(1);
    expect(await xOf(first)).toBeGreaterThan(await xOf(second));
    await expect.poll(async () => ((await page.locator(LANE).getAttribute("data-order")) ?? "").split(",").slice(0, 2)).toEqual([second, first]);
    await page.locator(`${TILE}[data-agent-id="${first}"]`).getByRole("button", { name: "Schließen" }).click();
    await page.locator(`${TILE}[data-agent-id="${second}"]`).getByRole("button", { name: "Schließen" }).click();
    await expect(page.locator(`${TILE}[data-agent-id="${second}"]`)).toHaveCount(0);

    const active = page.locator(`${LANE} ${TILE}`).first();
    const activeId = (await active.getAttribute("data-agent-id")) as string;
    await active.locator(".pin-btn").click();
    await expect(page.locator(`[data-testid="pinned-group"] ${TILE}[data-agent-id="${activeId}"]`)).toBeVisible();
    await page.locator(`${STRIP}[data-agent-id="${first}"]`).click();
    await expect(page.locator(`${TILE}[data-agent-id="${first}"]`)).toBeVisible();
    await expect.poll(async () => Math.abs((await xOf(first)) - (await slotX()))).toBeLessThanOrEqual(1);
    const pinnedBox = (await page.locator('[data-testid="pinned-group"]').boundingBox()) as { x: number; width: number };
    expect(Math.abs((await xOf(first)) - (pinnedBox.x + pinnedBox.width + 6))).toBeLessThanOrEqual(1);
    await page.waitForTimeout(6000);
    expect(Math.abs((await xOf(first)) - (await slotX())), "active agents never overtake a reopened one").toBeLessThanOrEqual(1);
    await context.close();
  });

  test("keyboard Enter opens a strip and closes the tile via its close button", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    const id = await open(page);
    const strip = page.locator(`${STRIP}[data-agent-id="${id}"]`);
    await strip.focus();
    await page.keyboard.press("Enter");
    const tile = page.locator(`${TILE}[data-agent-id="${id}"]`);
    await expect(tile).toBeVisible();
    await tile.getByRole("button", { name: "Schließen" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(`${STRIP}[data-agent-id="${id}"]`)).toBeVisible();
    await expect(tile).toHaveCount(0);
    await context.close();
  });

  test("× on a reopened finished agent returns it to the cards", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    const id = await open(page);
    await page.locator(`${STRIP}[data-agent-id="${id}"]`).click();
    const tile = page.locator(`${TILE}[data-agent-id="${id}"]`);
    await expect(tile).toBeVisible();
    await expect(tile.getByRole("button", { name: "Minimieren" })).toHaveCount(0);
    await tile.getByRole("button", { name: "Schließen" }).click();
    await expect(tile).toHaveCount(0);
    await expect(page.locator(`${STRIP}[data-agent-id="${id}"]`)).toBeVisible();
    await expect(page.locator('[data-testid="dock-tab"]')).toHaveCount(0);
    await context.close();
  });

  test("pin keeps a finished agent as a tile, Alle zuklappen releases it", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    const id = await open(page);
    await page.locator(`${STRIP}[data-agent-id="${id}"]`).click();
    const tile = page.locator(`${TILE}[data-agent-id="${id}"]`);
    await expect(tile).toBeVisible();
    const pin = tile.locator(".pin-btn");
    await expect(pin).toHaveAttribute("aria-pressed", "false");
    await pin.click();
    await expect(pin).toHaveAttribute("aria-pressed", "true");
    await tile.locator(".tile-title").click();
    await page.waitForTimeout(400);
    await expect(tile).toBeVisible();
    await page.waitForTimeout(5000);
    await expect(tile).toBeVisible();
    await page.keyboard.press("z");
    await expect(page.locator(`${STRIP}[data-agent-id="${id}"]`)).toBeVisible();
    await expect(tile).toHaveCount(0);
    await context.close();
  });

  test("Nur aktive hides the strip area", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    await open(page);
    await expect(page.locator('[data-testid="strip-area"]')).toBeVisible();
    await page.keyboard.press("a");
    await expect(page.locator(".app")).toHaveAttribute("data-only-active", "true");
    await expect(page.locator('[data-testid="strip-area"]')).toHaveCount(0);
    await page.keyboard.press("a");
    await expect(page.locator('[data-testid="strip-area"]')).toBeVisible();
    await context.close();
  });

  test("fullscreen hides master and header, Escape exits", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    await open(page);
    await page.getByRole("button", { name: "Vollbild" }).click();
    await expect(page.locator(MASTER)).toHaveCount(0);
    await expect(page.locator("header.header")).toHaveCount(0);
    await expect(page.locator(TILE).first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(MASTER)).toBeVisible();
    await expect(page.locator("header.header")).toBeVisible();
    await context.close();
  });
});
