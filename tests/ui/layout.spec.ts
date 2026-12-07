import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { MASTER, STRIP, TILE, generateOnce, makeDataDir, removeDir, shot, startServer, trackPageErrors, type TestServer } from "./helpers";

const SCENARIOS = ["single", "team", "workflow16", "workflow150"] as const;
const VIEWPORTS = [
  { width: 1920, height: 1080 },
  { width: 1440, height: 900 }
] as const;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function boxes(page: Page, selector: string): Promise<Box[]> {
  return page.$$eval(selector, (els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    })
  );
}

function overlapArea(a: Box, b: Box): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

const LANE = '[data-testid="agent-lane"]';
const PINNED = '[data-testid="pinned-group"]';

async function assertGeometry(page: Page): Promise<void> {
  const master = (await boxes(page, MASTER))[0];
  expect(master, "master tile exists").toBeTruthy();
  const tiles = await boxes(page, TILE);
  if (tiles.length > 0 && master) {
    const containers = await boxes(page, `${LANE}, ${PINNED}`);
    expect(containers.length).toBeGreaterThanOrEqual(1);
    for (const c of containers) expect(master.x + master.width).toBeLessThanOrEqual(c.x + 0.5);
    const main = (await boxes(page, "main.main"))[0] as Box;
    for (const t of tiles) {
      expect(Math.abs(t.y - master.y), "all columns share the master's top: no stacking").toBeLessThanOrEqual(0.5);
      expect(Math.abs(t.height - master.height), "all columns share the full height").toBeLessThanOrEqual(0.5);
      expect(t.height, "columns fill the main area, minus the reserved lane navigation row").toBeGreaterThanOrEqual(main.height - 42);
      expect(t.width).toBeGreaterThanOrEqual(300);
    }
  }
  const shown = await page.$$eval(TILE, (els) =>
    els
      .map((el) => {
        const r = el.getBoundingClientRect();
        const c = (el.closest('[data-testid="agent-lane"], [data-testid="pinned-group"]') ?? el).getBoundingClientRect();
        const x = Math.max(r.left, c.left);
        return { x, y: r.top, width: Math.min(r.right, c.right) - x, height: r.height };
      })
      .filter((b) => b.width > 0)
  );
  expect(shown.length).toBeGreaterThanOrEqual(Math.min(1, tiles.length));
  for (let i = 0; i < shown.length; i++) {
    for (let j = i + 1; j < shown.length; j++) {
      expect(overlapArea(shown[i] as Box, shown[j] as Box), `visible columns ${i} and ${j} overlap`).toBe(0);
    }
  }
  const titles = await page.$$eval(TILE, (els) =>
    els.map((tile) => {
      const title = tile.querySelector(".tile-title") as HTMLElement | null;
      if (!title) return { ok: false, reason: "no title" };
      const t = title.getBoundingClientRect();
      const r = tile.getBoundingClientRect();
      const cs = getComputedStyle(title);
      const inside = t.left >= r.left - 0.5 && t.right <= r.right + 0.5;
      const clipped = title.scrollWidth > title.clientWidth;
      const ellipsisOk = !clipped || (cs.textOverflow === "ellipsis" && cs.overflow === "hidden");
      return { ok: inside && ellipsisOk, reason: `inside=${inside} clipped=${clipped} textOverflow=${cs.textOverflow}` };
    })
  );
  for (const t of titles) expect(t.ok, t.reason).toBe(true);
}

test.describe("layout", () => {
  for (const scenario of SCENARIOS) {
    for (const vp of VIEWPORTS) {
      test(`${scenario} at ${vp.width}x${vp.height}`, async ({ browser }) => {
        const dataDir = makeDataDir(scenario);
        let server: TestServer | undefined;
        const context = await browser.newContext({ viewport: vp });
        try {
          server = await startServer(dataDir);
          const sessions = await generateOnce(scenario, dataDir);
          const agentTotal = sessions.reduce((n, s) => n + s.agentIds.length, 0);
          const page = await context.newPage();
          const errors = trackPageErrors(page);
          await page.goto(server.origin);
          await expect(page.locator(MASTER)).toBeVisible();
          await expect(page.locator(`${TILE}, ${STRIP}`).first()).toBeVisible();
          await page.waitForTimeout(5500);
          await page.waitForTimeout(300);

          const rendered = await page.locator(TILE).count();
          const lane = page.locator(LANE);
          const tiles = Number((await lane.getAttribute("data-count")) ?? 0);
          const laneDims = await lane.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
          const hiddenText = (await page.locator('[data-testid="drawer-more"] .kcard-count').textContent({ timeout: 500 }).catch(() => null)) ?? "";
          const hidden = Number(/\d+/.exec(hiddenText)?.[0] ?? 0);
          const strips = (await page.locator(STRIP).count()) + hidden;
          const doneStrips = (await page.locator(`${STRIP}[data-status="done"], ${STRIP}[data-status="failed"]`).count()) + hidden;
          const statuses = await page.$$eval(`${TILE}, ${STRIP}`, (els) => els.map((e) => e.getAttribute("data-status")));

          if (scenario === "single") {
            expect(tiles).toBeLessThanOrEqual(2);
            expect(tiles + strips).toBeGreaterThanOrEqual(1);
          } else if (scenario === "team") {
            expect(tiles).toBeGreaterThanOrEqual(3);
            expect(tiles + strips).toBe(agentTotal);
            expect(rendered).toBe(tiles);
          } else {
            expect(tiles).toBeGreaterThanOrEqual(16);
            expect(rendered, "lane is virtualized").toBeLessThan(tiles);
            expect(rendered).toBeLessThanOrEqual(12);
            expect(laneDims.sw, "lane scrolls horizontally").toBeGreaterThan(laneDims.cw);
            await expect(page.locator('[data-testid="more-active"]')).toHaveCount(0);
            await expect(page.locator('[data-testid="lane-count"]')).toHaveText(new RegExp(`^1[–0-9]*\\s*/\\s*${tiles} Agents$`));
          }
          if (doneStrips > 0) await expect(page.locator('[data-testid="strip-area"]')).toBeVisible();
          const finishedTiles = await page.locator(`${TILE}[data-status="done"], ${TILE}[data-status="failed"]`).count();
          expect(finishedTiles, `finished agents must not stay tiles: ${statuses.join(",")}`).toBe(0);
          if (scenario === "team" || scenario === "single") expect(doneStrips).toBeGreaterThanOrEqual(1);

          await assertGeometry(page);
          const headerFit = await page.$eval("header.header", (el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
          expect(headerFit.sw, "header must not overflow horizontally").toBeLessThanOrEqual(headerFit.cw + 1);
          await page.screenshot({ path: shot(`${scenario}-${vp.width}x${vp.height}.png`) });
          expect(errors).toEqual([]);
        } finally {
          await context.close();
          await server?.stop();
          removeDir(dataDir);
        }
      });
    }
  }

  test("team shows six tiles with status at 1920x1080", async ({ browser }) => {
    const dataDir = makeDataDir("team6");
    let server: TestServer | undefined;
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    try {
      server = await startServer(dataDir);
      const sessions = await generateOnce("team", dataDir);
      const total = sessions.reduce((n, s) => n + s.agentIds.length, 0);
      expect(total).toBe(6);
      const page = await context.newPage();
      await page.goto(server.origin);
      await expect(page.locator(MASTER)).toBeVisible();
      await expect(page.locator(`${TILE}, ${STRIP}`).first()).toBeVisible();
      for (let guard = 0; guard < 10; guard++) {
        const strip = page.locator(STRIP).first();
        if ((await strip.count()) === 0) break;
        await strip.click();
        await page.waitForTimeout(150);
      }
      await expect(page.locator(TILE)).toHaveCount(6);
      const badges = await page.$$eval(`${TILE} [data-testid="status-line"]`, (els) => els.map((e) => (e.textContent ?? "").trim()));
      expect(badges).toHaveLength(6);
      for (const b of badges) expect(b.length).toBeGreaterThan(0);
      await page.waitForTimeout(600);
      for (const badge of await page.locator(`${TILE} [data-testid="status-line"]`).all()) await expect(badge).toBeAttached();
      await expect(page.locator(`${TILE} .badge, ${MASTER} .badge`)).toHaveCount(0);
      await expect(page.locator(`${MASTER} .chip`)).toHaveText("MASTER");
      await assertGeometry(page);
      await page.screenshot({ path: shot("team-6-tiles-1920x1080.png") });
    } finally {
      await context.close();
      await server?.stop();
      removeDir(dataDir);
    }
  });

  test("many agents: one row, horizontal scroll with keyboard, pinning keeps a column next to the master", async ({ browser }) => {
    const dataDir = makeDataDir("lane");
    let server: TestServer | undefined;
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      server = await startServer(dataDir);
      await generateOnce("workflow150", dataDir);
      const page = await context.newPage();
      const errors = trackPageErrors(page);
      await page.goto(server.origin);
      await expect(page.locator(MASTER)).toBeVisible();
      const lane = page.locator(LANE);
      await expect(page.locator(TILE).first()).toBeVisible();
      await expect(page.locator(`${TILE}[data-status="done"], ${TILE}[data-status="failed"]`)).toHaveCount(0, { timeout: 15_000 });
      await page.mouse.move(4, 4);
      await page.waitForTimeout(4500);
      const total = Number(await lane.getAttribute("data-count"));
      expect(total).toBeGreaterThanOrEqual(16);
      const dims = await lane.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
      expect(dims.sw).toBeGreaterThan(dims.cw * 3);
      await assertGeometry(page);

      await lane.focus();
      await page.keyboard.press("ArrowRight");
      await expect(lane).toHaveAttribute("data-first", "1");
      await page.keyboard.press("ArrowLeft");
      await expect(lane).toHaveAttribute("data-first", "0");
      await page.getByRole("button", { name: "Nach rechts blättern" }).click();
      await expect.poll(async () => Number(await lane.getAttribute("data-first"))).toBeGreaterThanOrEqual(2);
      await expect(page.getByRole("button", { name: "Nach links blättern" })).toBeEnabled();
      await lane.evaluate((el) => el.scrollTo({ left: 0, behavior: "instant" }));
      await expect(lane).toHaveAttribute("data-first", "0");

      const second = page.locator(`${LANE} ${TILE}`).nth(1);
      const id = (await second.getAttribute("data-agent-id")) as string;
      await second.locator(".pin-btn").click();
      const pinnedTile = page.locator(`${PINNED} ${TILE}[data-agent-id="${id}"]`);
      await expect(pinnedTile).toBeVisible();
      await expect(pinnedTile.locator(".pin-btn")).toHaveAttribute("aria-pressed", "true");
      await expect(pinnedTile.getByRole("button", { name: "Lösen" })).toBeVisible();
      await expect(pinnedTile.locator(".pin-mark")).toBeVisible();
      const ctl = await pinnedTile.locator(".tile-ctl button").evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((r) => ({ w: r.width, h: r.height })));
      for (const c of ctl) {
        expect(c.w).toBeGreaterThanOrEqual(24);
        expect(c.h).toBeGreaterThanOrEqual(24);
      }
      await expect(page.locator(`${LANE} ${TILE}[data-agent-id="${id}"]`)).toHaveCount(0);
      await page.waitForTimeout(500);
      const master = (await page.locator(MASTER).boundingBox()) as Box;
      const before = (await pinnedTile.boundingBox()) as Box;
      expect(Math.abs(before.x - (master.x + master.width + 6))).toBeLessThanOrEqual(1);
      expect(Math.abs(before.y - master.y)).toBeLessThanOrEqual(0.5);

      await lane.evaluate((el) => el.scrollTo({ left: el.scrollWidth, behavior: "instant" }));
      await expect.poll(async () => Number(await lane.getAttribute("data-last"))).toBe(total - 2);
      const after = (await pinnedTile.boundingBox()) as Box;
      expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(0.5);
      expect(await page.locator(TILE).count()).toBeLessThanOrEqual(12);
      await assertGeometry(page);
      await page.screenshot({ path: shot("lane-pinned-1440x900.png") });

      await page.reload();
      await expect(page.locator(`${PINNED} ${TILE}[data-agent-id="${id}"]`)).toBeVisible();
      await page.locator(`${PINNED} ${TILE}[data-agent-id="${id}"] .pin-btn`).click();
      await expect(page.locator(PINNED)).toHaveCount(0);
      await expect(page.locator(`${LANE} ${TILE}[data-agent-id="${id}"]`)).toBeVisible();
      await expect(lane).toHaveAttribute("data-count", String(total));
      expect(errors).toEqual([]);
    } finally {
      await context.close();
      await server?.stop();
      removeDir(dataDir);
    }
  });

  test("column widths follow the index-card unit: master 2 U, three or more equal with a 2 U minimum", async ({ browser }) => {
    const dataDir = makeDataDir("units");
    let server: TestServer | undefined;
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    try {
      server = await startServer(dataDir);
      await generateOnce("team", dataDir);
      const page = await context.newPage();
      await page.goto(server.origin);
      await expect(page.locator(MASTER)).toBeVisible();
      await expect(page.locator(STRIP).first()).toBeVisible();
      await page.keyboard.press("m");
      const cards = await boxes(page, STRIP);
      const unit = (cards[1] as Box).x - (cards[0] as Box).x;
      expect(unit).toBeGreaterThan(200);
      await expect.poll(async () => Math.abs(((await boxes(page, MASTER))[0] as Box).width - (2 * unit - 6)), { message: "master settles at 2 units" }).toBeLessThanOrEqual(1);
      await expect.poll(async () => (await boxes(page, TILE)).length).toBe(3);
      const master = (await boxes(page, MASTER))[0] as Box;
      expect(Math.abs(master.x - (cards[0] as Box).x)).toBeLessThanOrEqual(1);

      const widthsNow = async () => (await boxes(page, TILE)).map((b) => b.width);
      const three = await widthsNow();
      expect(three).toHaveLength(3);
      for (const w of three) expect(Math.abs(w - (three[0] as number))).toBeLessThanOrEqual(1);
      expect(three[0] as number).toBeGreaterThanOrEqual(2 * unit - 19);
      expect(await page.locator(LANE).evaluate((el) => el.scrollWidth <= el.clientWidth + 1), "three columns fit next to the dock").toBe(true);
      const firstTile = (await boxes(page, TILE))[0] as Box;
      expect(Math.abs(firstTile.x - (cards[2] as Box).x), "columns line up with the card grid").toBeLessThanOrEqual(1);

      const pins = page.locator(`${LANE} ${TILE} .pin-btn`);
      await pins.first().click();
      await expect(page.locator(`${PINNED} ${TILE}`)).toHaveCount(1);
      const pinnedThree = await widthsNow();
      expect(pinnedThree).toHaveLength(3);
      for (const w of pinnedThree) expect(Math.abs(w - (three[0] as number)), "pinned columns count as columns").toBeLessThanOrEqual(1);
      await page.locator(`${PINNED} ${TILE} .pin-btn`).click();
      await expect(page.locator(PINNED)).toHaveCount(0);

      await page.setViewportSize({ width: 1440, height: 900 });
      await expect.poll(async () => (await page.locator(LANE).evaluate((el) => el.scrollWidth > el.clientWidth + 1))).toBe(true);
      const narrowCards = await boxes(page, STRIP);
      const narrowUnit = (narrowCards[1] as Box).x - (narrowCards[0] as Box).x;
      await expect.poll(async () => Math.max(...(await widthsNow()).map((w) => Math.abs(w - (2 * narrowUnit - 6)))), { message: "minimum of two units, then scroll" }).toBeLessThanOrEqual(1);
    } finally {
      await context.close();
      await server?.stop();
      removeDir(dataDir);
    }
  });

  test("one or two columns fill the lane up to one gap before the dock", async ({ browser }) => {
    const dataDir = makeDataDir("unit1");
    let server: TestServer | undefined;
    const vw = 1920;
    const context = await browser.newContext({ viewport: { width: vw, height: 1080 } });
    try {
      server = await startServer(dataDir);
      await generateOnce("team", dataDir);
      const page = await context.newPage();
      await page.goto(server.origin);
      await expect(page.locator(MASTER)).toBeVisible();
      await expect(page.locator(TILE)).toHaveCount(3);
      await page.keyboard.press("m");
      const unit = (vw - 6) / Math.floor((vw - 6) / 238);
      const expectWidths = async (count: number, width: number) => {
        await expect(page.locator(TILE)).toHaveCount(count);
        const widths = (await boxes(page, TILE)).map((b) => b.width);
        for (const w of widths) expect(Math.abs(w - width), `${count} column(s) at ${width}px`).toBeLessThanOrEqual(1);
      };
      const docked = 6 * unit - 6 - 36;
      await expectWidths(3, 2 * unit - 6 - 12);
      await page.locator(`${TILE} [aria-label="Minimieren"]`).last().click();
      await expectWidths(2, (docked - 6) / 2);
      await page.locator(`${TILE} [aria-label="Minimieren"]`).last().click();
      await expectWidths(1, docked);
      const lane = await page.locator(LANE).evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
      expect(lane.sw).toBeLessThanOrEqual(lane.cw + 1);
      const tile = (await boxes(page, TILE))[0] as Box;
      const dock = (await boxes(page, '[data-testid="agent-dock"]'))[0] as Box;
      expect(Math.abs(dock.x - (tile.x + tile.width) - 6), "one gap between the column and the dock").toBeLessThanOrEqual(1);
    } finally {
      await context.close();
      await server?.stop();
      removeDir(dataDir);
    }
  });

  test("minimize docks an active agent as a vertical tab at the right edge, a click restores it", async ({ browser }) => {
    const dataDir = makeDataDir("dock");
    let server: TestServer | undefined;
    const vw = 1920;
    const context = await browser.newContext({ viewport: { width: vw, height: 1080 } });
    try {
      server = await startServer(dataDir);
      await generateOnce("team", dataDir);
      const page = await context.newPage();
      const errors = trackPageErrors(page);
      await page.goto(server.origin);
      await expect(page.locator(TILE)).toHaveCount(3);
      await page.mouse.move(4, 4);
      await page.waitForTimeout(600);
      const DOCK_TAB = '[data-testid="dock-tab"]';
      await expect(page.locator(DOCK_TAB)).toHaveCount(0);
      const order = await page.$$eval(TILE, (els) => els.map((e) => e.getAttribute("data-agent-id")));
      const id = order[1] as string;
      const tile = page.locator(`${TILE}[data-agent-id="${id}"]`);
      await expect(tile.getByRole("button", { name: "Schließen" })).toHaveCount(0);
      await tile.getByRole("button", { name: "Minimieren" }).click();
      await expect(tile).toHaveCount(0);
      const tab = page.locator(`${DOCK_TAB}[data-agent-id="${id}"]`);
      await expect(tab).toBeVisible();
      await expect(page.locator(`${STRIP}[data-agent-id="${id}"]`)).toHaveCount(0);
      await page.waitForTimeout(500);
      const box = (await tab.boundingBox()) as Box;
      expect(box.height).toBeGreaterThan(box.width);
      expect(box.x + box.width).toBeGreaterThanOrEqual(vw - 8);
      expect(box.x).toBeGreaterThan(vw - 48);
      const lane = (await boxes(page, LANE))[0] as Box;
      expect(lane.x + lane.width).toBeLessThanOrEqual(box.x + 0.5);
      await expect(tab).toHaveAccessibleName(/^Wiederherstellen: /);
      await assertGeometry(page);
      await page.screenshot({ path: shot("dock-1920x1080.png") });

      await page.reload();
      await expect(page.locator(`${DOCK_TAB}[data-agent-id="${id}"]`)).toBeVisible();
      await page.locator(`${DOCK_TAB}[data-agent-id="${id}"]`).click();
      await expect(page.locator(DOCK_TAB)).toHaveCount(0);
      await expect(page.locator(TILE)).toHaveCount(3);
      await page.mouse.move(4, 4);
      await page.waitForTimeout(600);
      const laneOrder = async () => ((await page.locator(LANE).getAttribute("data-order")) ?? "").split(",");
      const settled = await laneOrder();
      const again = settled[1] as string;
      await page.locator(`${TILE}[data-agent-id="${again}"]`).getByRole("button", { name: "Minimieren" }).click();
      await expect(page.locator(TILE)).toHaveCount(2);
      await page.locator(`${DOCK_TAB}[data-agent-id="${again}"]`).click();
      await expect(page.locator(TILE)).toHaveCount(3);
      expect(await laneOrder(), "a restored column returns to its previous place").toEqual(settled);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
      await server?.stop();
      removeDir(dataDir);
    }
  });

  for (const vp of VIEWPORTS) {
    test(`header children never overlap at ${vp.width}px, even with long names`, async ({ browser }) => {
      const dataDir = makeDataDir("header");
      let server: TestServer | undefined;
      const context = await browser.newContext({ viewport: vp });
      try {
        const project = "-work-ein-ausgesprochen-langer-projektname-mit-vielen-teilen-und-noch-mehr";
        fs.mkdirSync(path.join(dataDir, project), { recursive: true });
        const prompt = "Wichtiger Hinweis: ich sehe den Agent gerade nicht im Agent Cockpit, aber das ist ein sehr langer Titel ".repeat(3);
        const record = (type: string, content: unknown, ts: number) =>
          `${JSON.stringify({ type, uuid: `h-${ts}`, sessionId: "sess-long", timestamp: new Date(ts).toISOString(), cwd: "/work/lang", message: type === "user" ? { role: "user", content } : { role: "assistant", model: "claude-test", content, stop_reason: null } })}\n`;
        fs.writeFileSync(path.join(dataDir, project, "sess-long.jsonl"), record("user", prompt, Date.now() - 5000) + record("assistant", [{ type: "text", text: "Antwort" }], Date.now() - 4000));
        server = await startServer(dataDir);
        await generateOnce("workflow150", dataDir);
        const page = await context.newPage();
        await page.goto(server.origin);
        await expect(page.locator(MASTER)).toBeVisible();
        const check = async (label: string) => {
          const rects = await page.$$eval("header.header > *, header.header .crumbs > *, header.header .toggles > *", (els) =>
            els
              .filter((el) => !el.matches(".crumbs, .toggles, .spacer"))
              .map((el) => {
                const r = el.getBoundingClientRect();
                return { x: r.x, y: r.y, width: r.width, height: r.height, name: el.className || el.tagName };
              })
          );
          expect(rects.length).toBeGreaterThan(10);
          for (let i = 0; i < rects.length; i++) {
            const a = rects[i] as Box & { name: string };
            expect(a.width, `${label}: ${a.name} has width`).toBeGreaterThan(0);
            expect(a.x + a.width, `${label}: ${a.name} inside the viewport`).toBeLessThanOrEqual(vp.width + 0.5);
            for (let j = i + 1; j < rects.length; j++) {
              const b = rects[j] as Box & { name: string };
              expect(overlapArea(a, b), `${label}: ${a.name} overlaps ${b.name}`).toBe(0);
            }
          }
          const fit = await page.$eval("header.header", (el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
          expect(fit.sw, `${label}: header fits one row`).toBeLessThanOrEqual(fit.cw + 1);
          const selects = await page.$$eval("header.header select", (els) => els.map((el) => el.getBoundingClientRect().width));
          for (const w of selects) expect(w, `${label}: selects keep their text`).toBeGreaterThanOrEqual(100);
        };
        await check("auto");
        expect(await page.locator("header.header").innerText()).not.toContain("Wichtiger Hinweis");
        const session = page.getByRole("combobox", { name: "Session" });
        const values = await session.locator("option").evaluateAll((els) => els.map((e) => (e as HTMLOptionElement).value).filter(Boolean));
        for (const value of values) {
          await session.selectOption(value);
          await check(`manual ${value.slice(0, 20)}`);
        }
        const texts = await session.locator("option").allTextContents();
        for (const text of texts) expect(text).not.toContain("Wichtiger Hinweis");
        await page.getByRole("combobox", { name: "Projekt" }).selectOption({ index: 1 });
        await check("project");
        await page.screenshot({ path: shot(`header-${vp.width}.png`), clip: { x: 0, y: 0, width: vp.width, height: 60 } });
      } finally {
        await context.close();
        await server?.stop();
        removeDir(dataDir);
      }
    });
  }
});
