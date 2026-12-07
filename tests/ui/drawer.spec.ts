import { expect, test, type Page } from "@playwright/test";
import { MASTER, STRIP, generateOnce, makeDataDir, removeDir, shot, startServer, startStreaming, waitForFile, type TestServer } from "./helpers";

const VIEWPORT = { width: 1440, height: 900 };
const AREA = '[data-testid="strip-area"]';
const MORE = '[data-testid="drawer-more"]';

async function distinctRows(page: Page): Promise<number> {
  const tops = await page.$$eval(`${AREA} .kcard`, (els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
  return new Set(tops).size;
}

test.describe("drawer", () => {
  let dataDir = "";
  let server: TestServer | undefined;

  test.beforeEach(async () => {
    dataDir = makeDataDir("drawer");
    server = await startServer(dataDir);
  });

  test.afterEach(async () => {
    await server?.stop();
    removeDir(dataDir);
  });

  test("one finished agent reserves the full window width at the bottom", async ({ browser }) => {
    const context = await browser.newContext({ viewport: VIEWPORT });
    const page = await context.newPage();
    await generateOnce("single", dataDir);
    await page.goto(server!.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    await expect(page.locator(`${STRIP}[data-status="done"], ${STRIP}[data-status="failed"]`).first()).toBeVisible();
    await expect(page.locator(AREA)).toHaveAttribute("data-state", "collapsed");
    await expect(page.locator(MORE)).toHaveCount(0);
    const box = await page.locator(AREA).boundingBox();
    expect(box).toBeTruthy();
    expect(box!.x).toBeLessThanOrEqual(0.5);
    expect(box!.width).toBeGreaterThanOrEqual(VIEWPORT.width - 1);
    expect(box!.y + box!.height).toBeGreaterThanOrEqual(VIEWPORT.height - 1);
    const master = await page.locator(MASTER).boundingBox();
    expect(master!.y + master!.height).toBeLessThanOrEqual(box!.y + 0.5);
    await context.close();
  });

  test("many finished agents: two rows, more card, expand, scroll, collapse", async ({ browser }) => {
    const context = await browser.newContext({ viewport: VIEWPORT });
    const page = await context.newPage();
    await generateOnce("workflow150", dataDir);
    await page.goto(server!.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    const area = page.locator(AREA);
    await expect(area).toHaveAttribute("data-state", "collapsed");
    await expect(page.locator(MORE)).toBeVisible();
    await expect.poll(async () => page.locator(`${AREA} .kcard`).count()).toBeGreaterThan(8);

    expect(await distinctRows(page)).toBe(2);
    const cards = await page.$$eval(`${AREA} .kcard`, (els) => els.map((e) => e.getAttribute("data-testid")));
    expect(cards[cards.length - 1]).toBe("drawer-more");
    const hidden = Number(/\d+/.exec((await page.locator(`${MORE} .kcard-count`).textContent()) ?? "")?.[0]);
    expect(hidden).toBeGreaterThan(10);
    const collapsedBox = await area.boundingBox();
    await page.screenshot({ path: shot("drawer-collapsed.png") });

    await page.locator(MORE).click();
    await expect(area).toHaveAttribute("data-state", "expanded");
    await expect(page.locator(`${AREA} .drawer-body`)).not.toHaveAttribute("data-opening", "true");
    const box = await area.boundingBox();
    expect(box!.height).toBeLessThanOrEqual(VIEWPORT.height / 3 + 1);
    expect(box!.height).toBeGreaterThan(collapsedBox!.height);
    const body = page.locator(`${AREA} .drawer-body`);
    const dims = await body.evaluate((el) => ({ sh: el.scrollHeight, ch: el.clientHeight }));
    expect(dims.sh).toBeGreaterThan(dims.ch);
    const firstId = await page.locator(`${AREA} .kcard`).first().getAttribute("data-agent-id");
    await body.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect.poll(async () => page.locator(`${AREA} .kcard`).first().getAttribute("data-agent-id")).not.toBe(firstId);
    const lastIds = await page.$$eval(`${AREA} .kcard`, (els) => els.map((e) => e.getAttribute("data-agent-id")));
    expect(lastIds).not.toContain(firstId);
    expect(lastIds.length).toBeLessThan(60);
    await body.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect.poll(async () => page.locator(`${AREA} .kcard`).first().getAttribute("data-agent-id")).toBe(firstId);
    await page.screenshot({ path: shot("drawer-expanded.png") });

    await page.keyboard.press("Escape");
    await expect(area).toHaveAttribute("data-state", "collapsed");
    await page.mouse.move(4, 4);
    await expect.poll(() => distinctRows(page)).toBe(2);
    await expect(page.locator(MORE)).toBeVisible();
    await expect(page.locator(MORE), "the stack re-forms after the animated collapse").toHaveClass(/kcard-more-form/);
    await expect(page.locator(`${AREA} .drawer-body`)).not.toHaveAttribute("data-closing", "true");
    await page.locator(MORE).click();
    await area.getByRole("button", { name: "Einklappen" }).click();
    await expect(area).toHaveAttribute("data-state", "collapsed");
    await context.close();
  });

  test("keyboard: Enter on the more card moves focus to the first hidden card, Escape returns to the toggle", async ({ browser }) => {
    const context = await browser.newContext({ viewport: VIEWPORT });
    const page = await context.newPage();
    await generateOnce("workflow150", dataDir);
    await page.goto(server!.origin);
    const area = page.locator(AREA);
    const more = page.locator(MORE);
    await expect(more).toBeVisible();
    const before = await page.$$eval(`${AREA} .kcard[data-agent-id]`, (els) => els.length);
    await more.focus();
    await page.keyboard.press("Enter");
    await expect(area).toHaveAttribute("data-state", "expanded");
    const toggle = area.getByRole("button", { name: "Einklappen" });
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const focused = page.locator(`${AREA} .kcard:focus`);
    await expect(focused).toHaveCount(1);
    const index = await page.$$eval(`${AREA} .kcard[data-agent-id]`, (els) => els.findIndex((e) => e === document.activeElement));
    expect(index).toBe(before);
    await page.keyboard.press("Escape");
    await expect(area).toHaveAttribute("data-state", "collapsed");
    await expect(page.getByRole("button", { name: "Alle anzeigen" })).toBeFocused();
    await context.close();
  });

  test("Nur aktive hides the drawer", async ({ browser }) => {
    const context = await browser.newContext({ viewport: VIEWPORT });
    const page = await context.newPage();
    await generateOnce("team", dataDir);
    await page.goto(server!.origin);
    await expect(page.locator(AREA)).toBeVisible();
    await page.keyboard.press("a");
    await expect(page.locator(AREA)).toHaveCount(0);
    await page.keyboard.press("a");
    await expect(page.locator(AREA)).toBeVisible();
    await context.close();
  });

  test("the newest finished card enters top-left and pushes the others one slot along in reading order", async ({ browser }) => {
    const run = startStreaming("workflow16", dataDir, 4);
    try {
      await waitForFile(dataDir);
      const context = await browser.newContext({ viewport: VIEWPORT });
      const page = await context.newPage();
      await page.goto(server!.origin);
      await expect(page.locator(MASTER)).toBeVisible();
      const cards = `${AREA} .kcard[data-agent-id]`;
      await expect.poll(() => page.locator(cards).count(), { timeout: 90_000 }).toBeGreaterThanOrEqual(2);
      await page.mouse.move(4, 4);
      await page.evaluate((selector) => {
        const w = window as unknown as { cardMotion: number };
        w.cardMotion = 0;
        const watch = () => {
          let moving = 0;
          for (const el of document.querySelectorAll(selector)) if (el.getAnimations().length > 0) moving += 1;
          w.cardMotion = Math.max(w.cardMotion, moving);
          requestAnimationFrame(watch);
        };
        requestAnimationFrame(watch);
      }, cards);
      const snap = () =>
        page.$$eval(cards, (els) =>
          els.map((e) => {
            const r = e.getBoundingClientRect();
            return { id: e.getAttribute("data-agent-id") ?? "", x: Math.round(r.left), y: Math.round(r.top) };
          })
        );
      await page.waitForTimeout(700);
      const before = await snap();
      const first = before[0]?.id ?? "";
      await expect.poll(async () => (await snap())[0]?.id, { timeout: 90_000 }).not.toBe(first);
      await page.waitForTimeout(900);
      const after = await snap();
      const shift = after.findIndex((c) => c.id === first);
      expect(shift, "the previous top-left card moved along, it did not vanish").toBeGreaterThanOrEqual(1);
      const known = new Set(before.map((c) => c.id));
      for (let i = 0; i < shift; i += 1) expect(known.has(after[i]?.id ?? ""), "cards in front of it are newly finished").toBe(false);
      for (let i = 0; i + shift < after.length && i < before.length; i += 1) expect(after[i + shift]?.id, `card ${i} moved ${shift} slot(s) along`).toBe(before[i]?.id);
      expect(after[0]?.x).toBe(Math.min(...after.map((c) => c.x)));
      expect(after[0]?.y).toBe(Math.min(...after.map((c) => c.y)));
      for (let i = 0; i < before.length && i < after.length; i += 1) expect({ x: after[i]?.x, y: after[i]?.y }, `slot ${i} stays where it was`).toEqual({ x: before[i]?.x, y: before[i]?.y });
      for (let i = 1; i < after.length; i += 1) {
        const a = after[i - 1] as { x: number; y: number };
        const b = after[i] as { x: number; y: number };
        expect(b.y > a.y || (b.y === a.y && b.x > a.x), "reading order: left to right, then the next row").toBe(true);
      }
      expect(await page.evaluate(() => (window as unknown as { cardMotion: number }).cardMotion), "the cards slid to their new slots").toBeGreaterThan(0);
      await context.close();
    } finally {
      await run.stop();
    }
  });
});
