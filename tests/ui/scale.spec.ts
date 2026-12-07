import { expect, test } from "@playwright/test";
import { MASTER, TILE, makeDataDir, removeDir, rssKb, shot, startServer, startStreaming, waitForFile, writeResult } from "./helpers";

const RUN_MS = 40_000;

test("workflow150 under load: flush rate, responsiveness, long tasks, server memory", async ({ browser }) => {
  test.setTimeout(180_000);
  const dataDir = makeDataDir("scale");
  const server = await startServer(dataDir);
  const run = startStreaming("workflow150", dataDir, 4);
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  try {
    await waitForFile(dataDir);
    const page = await context.newPage();
    await page.addInitScript(() => {
      const w = window as unknown as Record<string, unknown>;
      w.__longTasks = [] as number[];
      w.__samples = [] as Array<{ t: number; f: number }>;
      w.__latencies = [] as number[];
      try {
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) (w.__longTasks as number[]).push(e.duration);
        }).observe({ type: "longtask", buffered: true });
      } catch {
        w.__longTasks = [];
      }
      setInterval(() => {
        const s = (window as unknown as { __cockpitStats?: { flushes: number } }).__cockpitStats;
        (w.__samples as Array<{ t: number; f: number }>).push({ t: performance.now(), f: s ? s.flushes : 0 });
      }, 100);
      let down = 0;
      document.addEventListener(
        "keydown",
        (e) => {
          if (e.key === "a") down = e.timeStamp;
        },
        true
      );
      document.addEventListener("DOMContentLoaded", () => {
        const mo = new MutationObserver((records) => {
          for (const r of records) {
            if (r.attributeName === "data-only-active" && (r.target as HTMLElement).classList.contains("app") && down > 0) {
              (w.__latencies as number[]).push(performance.now() - down);
              down = 0;
            }
          }
        });
        mo.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-only-active"] });
      });
    });
    await page.goto(server.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    await expect(page.locator(TILE).first()).toBeVisible();

    const rss: Array<{ t: number; kb: number }> = [];
    const t0 = Date.now();
    const clickLatencies: number[] = [];
    const wallClicks: number[] = [];
    let nextClick = 8000;
    let clicks = 0;
    let nextRss = 0;
    let bestActive = -1;
    let maxLaneCount = 0;
    let maxRendered = 0;
    const lane = page.locator('[data-testid="agent-lane"]');
    let nextShot = 4000;
    const btn = page.locator(".app");
    while (Date.now() - t0 < RUN_MS) {
      const el = Date.now() - t0;
      if (el >= nextRss) {
        rss.push({ t: el, kb: rssKb(server.pid) });
        nextRss += 2000;
      }
      if (clicks < 5 && el >= nextClick) {
        const before = (await btn.getAttribute("data-only-active")) === "true";
        const start = Date.now();
        await page.keyboard.press("a");
        await expect(btn).toHaveAttribute("data-only-active", before ? "false" : "true", { timeout: 2000 });
        wallClicks.push(Date.now() - start);
        clicks += 1;
        nextClick += 6000;
      }
      if (el >= nextShot && (await btn.getAttribute("data-only-active")) === "false") {
        const text = (await page.locator('[data-testid="header-counters"]').textContent()) ?? "";
        const active = Number(/^\s*(\d+)/.exec(text)?.[1] ?? 0);
        const laneCount = Number((await lane.getAttribute("data-count")) ?? 0);
        const rendered = await page.locator(TILE).count();
        maxLaneCount = Math.max(maxLaneCount, laneCount);
        maxRendered = Math.max(maxRendered, rendered);
        if (laneCount > 12) {
          const dims = await lane.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
          expect(dims.sw).toBeGreaterThan(dims.cw * 2);
          await lane.evaluate((el) => el.scrollBy({ left: el.clientWidth, behavior: "instant" }));
        }
        if (active > bestActive) {
          bestActive = active;
          await page.screenshot({ path: shot("workflow150-load-1920x1080.png") });
        }
        nextShot += 3000;
      }
      await page.waitForTimeout(100);
    }
    rss.push({ t: Date.now() - t0, kb: rssKb(server.pid) });
    await page.waitForTimeout(300);

    const data = await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      return {
        longTasks: w.__longTasks as number[],
        samples: w.__samples as Array<{ t: number; f: number }>,
        latencies: w.__latencies as number[],
        stats: (window as unknown as { __cockpitStats: unknown }).__cockpitStats
      };
    });
    for (const l of data.latencies) clickLatencies.push(l);

    let maxWindow = 0;
    for (let i = 0; i < data.samples.length; i++) {
      const a = data.samples[i] as { t: number; f: number };
      let j = i;
      while (j + 1 < data.samples.length && (data.samples[j + 1] as { t: number }).t - a.t <= 1000) j++;
      const b = data.samples[j] as { t: number; f: number };
      if (b.t - a.t >= 900) maxWindow = Math.max(maxWindow, b.f - a.f);
    }
    const perSecond: number[] = [];
    let lastIdx = 0;
    const first = data.samples[0];
    if (first) {
      for (let i = 1; i < data.samples.length; i++) {
        const s = data.samples[i] as { t: number; f: number };
        if (s.t - (data.samples[lastIdx] as { t: number }).t >= 1000) {
          perSecond.push(s.f - (data.samples[lastIdx] as { f: number }).f);
          lastIdx = i;
        }
      }
    }
    const rssAt10 = (rss.find((r) => r.t >= 10_000) ?? rss[0])?.kb ?? 0;
    const rssEnd = rss[rss.length - 1]?.kb ?? 0;
    const growthMb = (rssEnd - rssAt10) / 1024;
    const longTasks = data.longTasks;
    const result = {
      scenario: "workflow150",
      laneColumnsMax: maxLaneCount,
      renderedTilesMax: maxRendered,
      screenshotActiveAgents: bestActive,
      speed: 4,
      durationMs: RUN_MS,
      flushesPerSecondMax: Math.max(0, ...perSecond),
      flushesSlidingWindowMax: maxWindow,
      flushesPerSecondSamples: perSecond,
      totalFlushes: (data.stats as { flushes: number }).flushes,
      eventsReceived: (data.stats as { eventsReceived: number }).eventsReceived,
      nurAktiveInputToPressedMs: clickLatencies,
      nurAktiveWallClockMs: wallClicks,
      longTaskCount: longTasks.length,
      longTaskMaxMs: Math.max(0, ...longTasks),
      longTaskTotalMs: longTasks.reduce((a, b) => a + b, 0),
      rssSamplesMb: rss.map((r) => ({ tSec: Math.round(r.t / 1000), mb: Math.round((r.kb / 1024) * 10) / 10 })),
      rssAtSecond10Mb: Math.round((rssAt10 / 1024) * 10) / 10,
      rssEndMb: Math.round((rssEnd / 1024) * 10) / 10,
      rssGrowthMb: Math.round(growthMb * 10) / 10
    };
    writeResult("scale.json", result);
    console.log(JSON.stringify(result, null, 2));

    expect(maxLaneCount, "lane holds many active agents").toBeGreaterThan(12);
    expect(maxRendered, "lane is virtualized").toBeLessThanOrEqual(12);
    expect(perSecond.length).toBeGreaterThan(30);
    expect(result.flushesPerSecondMax).toBeLessThanOrEqual(11);
    expect(result.flushesSlidingWindowMax).toBeLessThanOrEqual(11);
    expect(clickLatencies.length).toBe(5);
    for (const l of clickLatencies) expect(l).toBeLessThan(300);
    for (const l of wallClicks) expect(l).toBeLessThan(300);
    expect(growthMb).toBeLessThan(50);
  } finally {
    await context.close();
    await run.stop();
    await server.stop();
    removeDir(dataDir);
  }
});
