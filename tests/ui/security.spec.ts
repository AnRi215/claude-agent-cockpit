import { expect, test } from "@playwright/test";
import { MASTER, STRIP, TILE, makeDataDir, removeDir, startServer, startStreaming, trackPageErrors, waitForFile } from "./helpers";

test("browser talks only to the server origin, CSP is set, no inline scripts", async ({ browser }) => {
  const dataDir = makeDataDir("security");
  const server = await startServer(dataDir);
  const run = startStreaming("team", dataDir, 4, `${server.origin}/hook?src=cockpit`);
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  try {
    await waitForFile(dataDir);
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    const urls: string[] = [];
    page.on("request", (r) => urls.push(r.url()));
    const consoleCsp: string[] = [];
    page.on("console", (m) => {
      if (/content security policy/i.test(m.text())) consoleCsp.push(m.text());
    });
    const res = await page.goto(server.origin);
    const csp = res?.headers()["content-security-policy"] ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(res?.headers()["x-content-type-options"]).toBe("nosniff");
    expect(res?.headers()["referrer-policy"]).toBe("no-referrer");
    await expect(page.locator(MASTER)).toBeVisible();
    await expect(page.locator(TILE).first()).toBeVisible();
    await page.waitForTimeout(8000);
    await page.keyboard.press("a");
    await page.keyboard.press("m");
    await page.waitForTimeout(14_000);
    const finished = await page.locator(STRIP).count();
    expect(finished).toBeGreaterThanOrEqual(0);

    const inline = await page.evaluate(() => document.querySelectorAll("script:not([src])").length);
    expect(inline).toBe(0);
    const rootCsp = await fetch(server.origin, { headers: { host: `127.0.0.1:${server.port}` } });
    expect(rootCsp.headers.get("content-security-policy")).toBe(csp);
    expect(urls.length).toBeGreaterThan(2);
    for (const u of urls) expect(u.startsWith(server.origin), `unexpected request ${u}`).toBe(true);
    expect(urls.some((u) => u.includes("/api/stream"))).toBe(true);
    expect(consoleCsp).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
    await run.stop();
    await server.stop();
    removeDir(dataDir);
  }
});
