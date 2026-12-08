import http from "node:http";
import { expect, test, type Page } from "@playwright/test";
import { PALETTES } from "../../web/src/theme";
import { MASTER, TILE, generateOnce, makeDataDir, removeDir, shot, startServer, startStreaming, trackPageErrors, waitForFile, type StreamingRun, type TestServer } from "./helpers";

const USAGE = '[data-testid="header-usage"]';
const BAR_5H = '[data-testid="quota-5h"]';
const BAR_7D = '[data-testid="quota-7d"]';

function postStatusline(port: number, body: unknown): Promise<{ status: number; text: string }> {
  const data = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path: "/statusline?src=cockpit", method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(data) } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
      }
    );
    req.on("error", reject);
    req.end(data);
  });
}

function limits(five: number | null, seven: number | null, fiveResetMs = 3 * 3600_000, sevenResetMs = 4 * 86_400_000) {
  const sec = (ms: number) => Math.floor((Date.now() + ms) / 1000);
  const rate_limits: Record<string, unknown> = {};
  if (five !== null) rate_limits["five_hour"] = { used_percentage: five, resets_at: sec(fiveResetMs) };
  if (seven !== null) rate_limits["seven_day"] = { used_percentage: seven, resets_at: sec(sevenResetMs) };
  return { session_id: "x", model: { display_name: "Test" }, rate_limits };
}

function rgb(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

async function fillColor(page: Page, selector: string): Promise<string> {
  return page.locator(`${selector} .quota-fill`).evaluate((el) => getComputedStyle(el).backgroundColor);
}

async function headerFits(page: Page, label: string): Promise<void> {
  const fit = await page.$eval("header.header", (el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
  expect(fit.sw, `${label}: header fits one row`).toBeLessThanOrEqual(fit.cw + 1);
  const rects = await page.$$eval("header.header > *, header.header .usage > *", (els) =>
    els
      .filter((el) => !el.matches(".crumbs, .toggles, .spacer, .usage"))
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x, w: r.width, name: el.className || el.tagName };
      })
      .filter((r) => r.w > 1)
  );
  const vw = await page.evaluate(() => window.innerWidth);
  for (const r of rects) expect(r.x + r.w, `${label}: ${r.name} inside the viewport`).toBeLessThanOrEqual(vw + 0.5);
}

test.describe("token usage and quota", () => {
  let dataDir = "";
  let server: TestServer | undefined;
  let run: StreamingRun | undefined;

  test.afterEach(async () => {
    await run?.stop();
    run = undefined;
    await server?.stop();
    server = undefined;
    removeDir(dataDir);
  });

  test("usage numbers render, quota bars follow the thresholds in both themes", async ({ browser }) => {
    dataDir = makeDataDir("quota");
    server = await startServer(dataDir);
    run = startStreaming("team", dataDir, 1);
    await waitForFile(dataDir);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    await page.goto(server.origin);
    await expect(page.locator(MASTER)).toBeVisible();

    const total = page.locator('[data-testid="session-usage"]');
    await expect(total).toHaveText(/^\d[\d,]*(k|M)? tok$/);
    await expect(total).toHaveAttribute("title", /Eingabe [\d.]+ · Ausgabe [\d.]+ · Cache gelesen [\d.]+ · Cache geschrieben [\d.]+/);
    await expect(page.locator(USAGE)).toHaveAttribute("data-quota", "none");
    await expect(total).toHaveAttribute("title", /Statuszeile einrichten/);
    await expect(page.locator(".quota")).toHaveCount(0);
    await expect(page.locator(`${MASTER} [data-testid="agent-usage"]`)).toHaveText(/tok$/);
    await expect(page.locator(TILE).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.locator(`${TILE} [data-testid="agent-usage"]`).first()).toHaveText(/^\d[\d,]*(k|M)? tok$/, { timeout: 30_000 });
    await expect(page.locator(`${TILE} [data-testid="agent-usage"]`).first()).toHaveAttribute("title", /Token dieses Agents/);

    const res = await postStatusline(server.port, limits(42, 76));
    expect(res).toEqual({ status: 200, text: "Cockpit · 5h 42 % · 7d 76 %\n" });
    await expect(page.locator(USAGE)).toHaveAttribute("data-quota", "fresh");
    await expect(page.locator(BAR_5H)).toHaveAttribute("data-level", "ok");
    await expect(page.locator(BAR_7D)).toHaveAttribute("data-level", "warn");
    await expect(page.locator(`${BAR_5H} .quota-pct`)).toHaveText("42 %");
    await expect(page.locator(`${BAR_7D} .quota-label`)).toHaveText("Woche");
    await expect(page.locator(`${BAR_5H} [role="meter"]`)).toHaveAttribute("aria-valuenow", "42");
    await expect(page.locator(BAR_5H)).toHaveAttribute("title", /5-Stunden-Fenster: 42 % verbraucht · Reset (?:[^\n]*, )?\d\d:\d\d\n/);
    expect(await fillColor(page, BAR_5H)).toBe(rgb(PALETTES.dark.quotaOk));
    expect(await fillColor(page, BAR_7D)).toBe(rgb(PALETTES.dark.quotaWarn));
    const width = await page.locator(`${BAR_5H} .quota-fill`).evaluate((el) => el.getBoundingClientRect().width / (el.parentElement as HTMLElement).clientWidth);
    expect(width).toBeGreaterThan(0.38);
    expect(width).toBeLessThan(0.46);
    await headerFits(page, "1440 dark");
    await page.screenshot({ path: shot("quota-header-1440-dark.png"), clip: { x: 0, y: 0, width: 1440, height: 60 } });

    await postStatusline(server.port, limits(91, 85));
    await expect(page.locator(BAR_5H)).toHaveAttribute("data-level", "hot");
    await expect(page.locator(BAR_7D)).toHaveAttribute("data-level", "hot");
    expect(await fillColor(page, BAR_5H)).toBe(rgb(PALETTES.dark.quotaHot));

    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).toHaveClass(/theme-light/);
    await postStatusline(server.port, limits(10, 70));
    await expect(page.locator(BAR_7D)).toHaveAttribute("data-level", "warn");
    expect(await fillColor(page, BAR_5H)).toBe(rgb(PALETTES.light.quotaOk));
    expect(await fillColor(page, BAR_7D)).toBe(rgb(PALETTES.light.quotaWarn));
    expect(await page.locator(`${BAR_7D} .quota-pct`).evaluate((el) => getComputedStyle(el).color)).toBe(rgb(PALETTES.light.quotaWarn));
    await page.screenshot({ path: shot("quota-header-1440-light.png"), clip: { x: 0, y: 0, width: 1440, height: 60 } });

    await postStatusline(server.port, { session_id: "x" });
    await expect(page.locator(BAR_5H), "a status line without rate limits keeps the last quota").toBeVisible();
    expect(errors).toEqual([]);
    await context.close();
  });

  test("a fresh page gets the quota, it dims after 15 minutes and drops windows after their reset", async ({ browser }) => {
    dataDir = makeDataDir("quota-age");
    server = await startServer(dataDir);
    await generateOnce("single", dataDir);
    await postStatusline(server.port, limits(30, 50, 5 * 60_000));
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    await page.clock.install();
    await page.goto(server.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    await expect(page.locator(USAGE)).toHaveAttribute("data-quota", "fresh");
    await expect(page.locator(BAR_5H)).toBeVisible();
    await expect(page.locator('[data-testid="quota-age"]')).toHaveCount(0);

    await page.clock.fastForward("16:00");
    await expect(page.locator(USAGE)).toHaveAttribute("data-quota", "stale");
    await expect(page.locator(BAR_5H), "the 5h window reset after 5 minutes").toHaveCount(0);
    await expect(page.locator(BAR_7D)).toBeVisible();
    await expect(page.locator('[data-testid="quota-age"]')).toHaveText(/^Stand: vor 1[67] Min\.$/);
    await expect(page.locator(BAR_7D)).toHaveAttribute("title", /Stand: vor 1[67] Min\./);
    await expect.poll(async () => Number(await page.locator(BAR_7D).evaluate((el) => getComputedStyle(el).opacity))).toBeLessThan(0.7);
    expect(errors).toEqual([]);
    await context.close();
  });

  for (const lang of ["de", "en"] as const) {
    test(`header with quota and long names fits at 1280 px (${lang})`, async ({ browser }) => {
      dataDir = makeDataDir("quota-narrow");
      server = await startServer(dataDir);
      await generateOnce("workflow16", dataDir);
      await postStatusline(server.port, limits(99.6, 100));
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      await context.addInitScript((l) => localStorage.setItem("cockpit.lang", l), lang);
      const page = await context.newPage();
      const errors = trackPageErrors(page);
      await page.goto(server.origin);
      await expect(page.locator(MASTER)).toBeVisible();
      await expect(page.locator(BAR_7D)).toBeVisible();
      await expect(page.locator(`${BAR_5H} .quota-pct`)).toHaveText("100 %");
      await expect(page.locator('[data-testid="session-usage"]')).toBeVisible();
      await headerFits(page, `1280 ${lang}`);
      await page.screenshot({ path: shot(`quota-header-1280-${lang}.png`), clip: { x: 0, y: 0, width: 1280, height: 60 } });
      expect(errors).toEqual([]);
      await context.close();
    });
  }

  test("the help explains the quota bars and the setup command", async ({ browser }) => {
    dataDir = makeDataDir("quota-help");
    server = await startServer(dataDir);
    await generateOnce("single", dataDir);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.goto(server.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    await page.keyboard.press("h");
    const help = page.locator('[data-testid="help-quota"]');
    await expect(help).toBeVisible();
    await expect(help).toContainText("ab 85 %");
    await expect(help).toContainText("--statusline");
    await expect(help.locator(".quota-hot .quota-fill")).toHaveCount(1);
    await context.close();
  });
});
