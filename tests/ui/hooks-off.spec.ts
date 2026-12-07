import { expect, test } from "@playwright/test";
import { MASTER, STRIP, TILE, makeDataDir, removeDir, startServer, startStreaming, waitForFile } from "./helpers";

test("dashboard works with the scanner alone and no hooks", async ({ browser }) => {
  const dataDir = makeDataDir("hooksoff");
  const server = await startServer(dataDir);
  const run = startStreaming("team", dataDir, 4);
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  try {
    await waitForFile(dataDir);
    const page = await context.newPage();
    await page.goto(server.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    await expect(page.locator(TILE).first()).toBeVisible({ timeout: 15_000 });
    await expect(page.locator(`${STRIP}[data-status="done"], ${STRIP}[data-status="failed"]`).first()).toBeVisible({ timeout: 60_000 });
    const dbg = (await (await fetch(`${server.origin}/api/debug`)).json()) as { hookEvents: Record<string, number> };
    expect(dbg.hookEvents).toEqual({});
  } finally {
    await context.close();
    await run.stop();
    await server.stop();
    removeDir(dataDir);
  }
});
