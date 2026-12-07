import { expect, test } from "@playwright/test";
import { MASTER, STRIP, TILE, makeDataDir, removeDir, shot, startServer, startStreaming, trackPageErrors, waitForFile, type StreamingRun, type TestServer } from "./helpers";

async function lineCount(page: import("@playwright/test").Page): Promise<number> {
  return page.locator(".ln").count();
}

async function statusMap(page: import("@playwright/test").Page): Promise<string> {
  const entries = await page.$$eval(`${TILE}, ${STRIP}`, (els) => els.map((e) => `${e.getAttribute("data-agent-id")}:${e.getAttribute("data-status")}`));
  return entries.sort().join("|");
}

test.describe("live", () => {
  let dataDir = "";
  let server: TestServer | undefined;
  let run: StreamingRun | undefined;

  test.beforeEach(async () => {
    dataDir = makeDataDir("live");
    server = await startServer(dataDir);
    run = startStreaming("team", dataDir, 3);
    await waitForFile(dataDir);
  });

  test.afterEach(async () => {
    await run?.stop();
    await server?.stop();
    removeDir(dataDir);
  });

  test("new stream lines and status changes appear without reload, with screenshots", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    let reloads = 0;
    page.on("framenavigated", (f) => {
      if (f === page.mainFrame()) reloads += 1;
    });
    await page.goto(server!.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    await expect(page.locator(TILE).first()).toBeVisible();
    const counts: number[] = [await lineCount(page)];
    const maps = new Set<string>([await statusMap(page)]);
    const started = Date.now();
    for (let i = 1; i <= 4; i++) {
      await page.screenshot({ path: shot(`live-${i}.png`) });
      counts.push(await lineCount(page));
      maps.add(await statusMap(page));
      await page.waitForTimeout(1500);
    }
    while (Date.now() - started < 20_000) {
      await page.waitForTimeout(500);
      counts.push(await lineCount(page));
      maps.add(await statusMap(page));
    }
    expect(Math.max(...counts)).toBeGreaterThan(counts[0] as number);
    expect(counts[counts.length - 1]).toBeGreaterThan(counts[0] as number);
    expect(maps.size, "at least one data-status changed").toBeGreaterThan(1);
    expect(reloads).toBe(1);
    expect(errors).toEqual([]);
    await context.close();
  });

  test("status line animates and the toggle disables animations", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.goto(server!.origin);
    await expect(page.locator(`${TILE}[data-status="running"]`).first()).toBeVisible();
    const root = page.locator("html");
    await expect(root).not.toHaveClass(/no-anim/);
    const on = await page.evaluate(() => {
      const badge = document.querySelector('[data-testid="agent-tile"] .status-line') as HTMLElement;
      const icon = document.querySelector('[data-testid="agent-tile"][data-status="running"] .status-glyph') as HTMLElement;
      return {
        transition: getComputedStyle(badge).transitionDuration,
        animation: icon ? getComputedStyle(icon).animationName : "none"
      };
    });
    expect(on.transition).not.toBe("0s");
    expect(on.animation).not.toBe("none");
    await page.keyboard.press("m");
    await expect(root).toHaveClass(/no-anim/);
    const off = await page.evaluate(() => {
      const badge = document.querySelector('[data-testid="agent-tile"] .status-line') as HTMLElement;
      const icon = document.querySelector('[data-testid="agent-tile"] .status-glyph') as HTMLElement;
      return { transition: getComputedStyle(badge).transitionDuration, animation: getComputedStyle(icon).animationName };
    });
    expect(off.transition).toBe("0s");
    expect(off.animation).toBe("none");
    await context.close();
  });

  test("prefers-reduced-motion disables animations by default", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    const page = await context.newPage();
    await page.goto(server!.origin);
    await expect(page.locator(TILE).first()).toBeVisible();
    await expect(page.locator("html")).toHaveClass(/no-anim/);
    const res = await page.evaluate(() => {
      const badge = document.querySelector('[data-testid="agent-tile"] .status-line') as HTMLElement;
      const icon = document.querySelector('[data-testid="agent-tile"] .status-glyph') as HTMLElement;
      return { transition: getComputedStyle(badge).transitionDuration, animation: getComputedStyle(icon).animationName };
    });
    expect(res.transition).toBe("0s");
    expect(res.animation).toBe("none");
    await context.close();
  });

  test("emulateMedia reduced motion switches animations off for a fresh load", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(server!.origin);
    await expect(page.locator(TILE).first()).toBeVisible();
    await expect(page.locator("html")).toHaveClass(/no-anim/);
    await context.close();
  });
});
