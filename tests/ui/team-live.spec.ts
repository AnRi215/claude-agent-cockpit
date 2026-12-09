import { expect, test } from "@playwright/test";
import { MASTER, TILE, makeDataDir, removeDir, shot, startServer, startStreaming, waitForFile, type StreamingRun, type TestServer } from "./helpers";

test.describe("team live", () => {
  let dataDir = "";
  let server: TestServer | undefined;
  let run: StreamingRun | undefined;

  test.afterEach(async () => {
    await run?.stop();
    await server?.stop();
    removeDir(dataDir);
  });

  test("master left and the team's agent tiles side by side, each with a status, while the team works", async ({ browser }) => {
    dataDir = makeDataDir("team-live");
    server = await startServer(dataDir);
    run = startStreaming("team", dataDir, 1);
    await waitForFile(dataDir);
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    await page.goto(server.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    await expect(page.locator(`${TILE}[aria-label*="Background dependency audit"]`)).toBeVisible({ timeout: 40_000 });
    await page.waitForTimeout(2500);
    const tiles = page.locator(TILE);
    const count = await tiles.count();
    expect(count, "the short first agent may already have left, all others stay").toBeGreaterThanOrEqual(5);
    const masterBox = await page.locator(MASTER).boundingBox();
    const tops = new Set<number>();
    const heights = new Set<number>();
    for (let i = 0; i < count; i += 1) {
      const tile = tiles.nth(i);
      const box = await tile.boundingBox();
      expect(box && masterBox && box.x >= masterBox.x + masterBox.width).toBe(true);
      tops.add(Math.round(box!.y));
      heights.add(Math.round(box!.height));
      const status = await tile.getAttribute("data-status");
      expect(["queued", "running", "waiting", "done", "failed", "unknown"]).toContain(status);
      await expect(tile.locator('[data-testid="status-line"]')).toBeVisible();
      await expect(tile.locator(".chip")).toHaveText(/^(AGENT|WORKER|EXPLORE|PLAN)$/);
    }
    expect(tops.size, "agent columns never stack").toBe(1);
    expect(heights.size).toBe(1);
    expect([...tops][0]).toBe(Math.round(masterBox!.y));
    await expect(page.locator(`${MASTER} .badge, ${TILE} .badge`)).toHaveCount(0);
    await page.screenshot({ path: shot("team-live-6-tiles-1920x1080.png") });
    await context.close();
  });
});
