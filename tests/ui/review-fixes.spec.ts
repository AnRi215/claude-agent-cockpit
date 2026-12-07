import { expect, test, type Locator, type Page } from "@playwright/test";
import { MASTER, STRIP, TILE, generateOnce, makeDataDir, removeDir, startServer, trackPageErrors, type TestServer } from "./helpers";

const LANE = '[data-testid="agent-lane"]';
const PINNED = '[data-testid="pinned-group"]';
const DOCK = '[data-testid="agent-dock"]';
const DOCK_TAB = '[data-testid="dock-tab"]';

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

test.describe("review fixes", () => {
  let dataDir = "";
  let server: TestServer | undefined;

  test.beforeEach(async () => {
    dataDir = makeDataDir("review");
    server = await startServer(dataDir);
  });

  test.afterEach(async () => {
    await server?.stop();
    removeDir(dataDir);
  });

  async function openTeam(page: Page, hash = ""): Promise<void> {
    await generateOnce("team", dataDir);
    await page.goto(`${server!.origin}/${hash}`);
    await expect(page.locator(MASTER)).toBeVisible();
    await expect(page.locator(`${LANE} ${TILE}`)).toHaveCount(3);
  }

  const boxOf = async (locator: Locator) => (await locator.boundingBox()) as Box;

  const focused = (page: Page) =>
    page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      const owner = el?.closest<HTMLElement>("[data-agent-id]");
      return { tag: el?.tagName ?? "", cls: el?.className ?? "", id: owner?.dataset["agentId"] ?? "", owner: owner?.dataset["testid"] ?? "" };
    });

  async function pressOn(page: Page, locator: Locator): Promise<void> {
    await page.keyboard.press("Shift");
    await locator.focus();
    await page.keyboard.press("Enter");
  }

  test("two pins at 1440 leave a usable lane and nothing slides under the dock", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    await openTeam(page);
    await page.locator(`${LANE} ${TILE} .pin-btn`).first().click();
    await expect(page.locator(`${PINNED} ${TILE}`)).toHaveCount(1);
    await page.locator(`${LANE} ${TILE} .pin-btn`).first().click();
    await expect(page.locator(`${PINNED} ${TILE}`)).toHaveCount(2);
    await expect(page.locator(`${LANE} ${TILE}`)).toHaveCount(1);

    const unit = (1440 - 6) / 6;
    await expect.poll(async () => (await boxOf(page.locator(LANE))).width, { message: "the lane keeps at least one card unit" }).toBeGreaterThanOrEqual(unit - 7);
    const lane = await boxOf(page.locator(LANE));
    const dock = await boxOf(page.locator(DOCK));
    const tiles = await page.locator(TILE).evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((r) => ({ x: r.x, width: r.width })));
    expect(tiles).toHaveLength(3);
    for (const tile of tiles) {
      expect(Math.abs(tile.width - (tiles[0] as { width: number }).width), "equal columns").toBeLessThanOrEqual(1);
      expect(tile.width).toBeGreaterThanOrEqual(unit - 7);
      expect(tile.x + tile.width, "no column under the dock").toBeLessThanOrEqual(dock.x + 0.5);
    }
    const laneTile = await boxOf(page.locator(`${LANE} ${TILE}`));
    expect(laneTile.x).toBeGreaterThanOrEqual(lane.x - 0.5);
    expect(laneTile.x + laneTile.width).toBeLessThanOrEqual(lane.x + lane.width + 0.5);

    await page.locator(`${LANE} ${TILE} .pin-btn`).click();
    await expect(page.locator(`${PINNED} ${TILE}`)).toHaveCount(3);
    const all = await page.locator(TILE).evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((r) => ({ x: r.x, width: r.width })));
    for (const tile of all) expect(tile.x + tile.width, "three pins fit next to the dock").toBeLessThanOrEqual(dock.x + 0.5);

    await page.locator(`${PINNED} ${TILE} .pin-btn`).first().click();
    await page.locator(`${PINNED} ${TILE} .pin-btn`).first().click();
    await expect(page.locator(`${PINNED} ${TILE}`)).toHaveCount(1);
    await expect.poll(async () => (await boxOf(page.locator(`${PINNED} ${TILE}`))).width, { message: "back to the two-unit minimum once the lane is not starved" }).toBeGreaterThanOrEqual(2 * unit - 6 - 19);
    expect(errors).toEqual([]);
    await context.close();
  });

  test("keyboard focus follows the column through pin, unpin, minimise, restore, open and close", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    await openTeam(page);
    const id = (await page.locator(`${LANE} ${TILE}`).first().getAttribute("data-agent-id")) as string;
    const tile = (scope: string) => page.locator(`${scope} ${TILE}[data-agent-id="${id}"]`);

    await pressOn(page, tile(LANE).locator(".pin-btn"));
    await expect(tile(PINNED)).toBeVisible();
    await expect.poll(() => focused(page), { message: "pin" }).toMatchObject({ id, owner: "agent-tile", cls: expect.stringContaining("pin-btn") });
    await expect(tile(PINNED).locator(".pin-btn")).toBeFocused();

    await page.keyboard.press("Enter");
    await expect(tile(LANE)).toBeVisible();
    await expect.poll(() => focused(page), { message: "unpin" }).toMatchObject({ id, owner: "agent-tile", cls: expect.stringContaining("pin-btn") });

    await pressOn(page, tile(LANE).locator(".ctl-min"));
    await expect(page.locator(`${DOCK_TAB}[data-agent-id="${id}"]`)).toBeFocused();

    await page.keyboard.press("Enter");
    await expect(tile(LANE)).toBeVisible();
    await expect(tile(LANE).locator(".ctl-min")).toBeFocused();

    const card = page.locator(STRIP).first();
    const cardId = (await card.getAttribute("data-agent-id")) as string;
    await pressOn(page, card);
    const opened = page.locator(`${LANE} ${TILE}[data-agent-id="${cardId}"]`);
    await expect(opened).toBeVisible();
    await expect(opened.locator(".ctl-close")).toBeFocused();

    await page.keyboard.press("Enter");
    await expect(opened).toHaveCount(0);
    await expect(page.locator(`${STRIP}[data-agent-id="${cardId}"]`)).toBeFocused();
    expect(errors).toEqual([]);
    await context.close();
  });

  test("a mouse click on a control does not move the focus into another column", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    await openTeam(page);
    await page.locator(STRIP).first().click();
    await expect(page.locator(`${LANE} ${TILE}`)).toHaveCount(4);
    expect((await focused(page)).tag).toBe("BODY");
    await context.close();
  });

  test("PageDown and PageUp scroll a focused stream instead of the lane", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await generateOnce("workflow150", dataDir);
    await page.goto(server!.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    const lane = page.locator(LANE);
    const streams = page.locator(`${LANE} ${TILE} .stream`);
    await expect(streams.first()).toBeVisible();
    const overflowIndex = () =>
      streams.evaluateAll((els) => {
        let best = -1;
        let most = 200;
        els.forEach((el, i) => {
          const r = el.getBoundingClientRect();
          const visible = r.width > 0 && r.right <= window.innerWidth;
          const over = el.scrollHeight - el.clientHeight;
          if (visible && over > most) {
            most = over;
            best = i;
          }
        });
        return best;
      });
    await expect.poll(overflowIndex, { timeout: 20_000 }).toBeGreaterThanOrEqual(0);
    const stream = streams.nth(await overflowIndex());
    await stream.focus();
    await stream.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect.poll(() => stream.evaluate((el) => el.scrollTop)).toBe(0);
    await page.keyboard.press("PageDown");
    await expect.poll(() => stream.evaluate((el) => el.scrollTop), { message: "the stream pages down" }).toBeGreaterThan(100);
    await expect(lane).toHaveAttribute("data-first", "0");
    await page.keyboard.press("PageUp");
    await expect.poll(() => stream.evaluate((el) => el.scrollTop), { message: "the stream pages up" }).toBeLessThan(50);
    await expect(lane).toHaveAttribute("data-first", "0");

    await lane.focus();
    await page.keyboard.press("PageDown");
    await expect.poll(async () => Number(await lane.getAttribute("data-first")), { message: "on the lane itself PageDown still pages the columns" }).toBeGreaterThanOrEqual(1);
    await context.close();
  });

  test("a drag ends when the window loses focus or the button is no longer held", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    await openTeam(page);
    await page.locator(`${LANE} ${TILE} .pin-btn`).first().click();
    await page.locator(`${LANE} ${TILE} .pin-btn`).first().click();
    await expect(page.locator(`${PINNED} ${TILE}`)).toHaveCount(2);
    const order = await page.locator(PINNED).getAttribute("data-order");
    const body = await boxOf(page.locator(`${PINNED} ${TILE} .stream`).first());
    const at = { x: body.x + 60, y: body.y + 60 };
    const grab = async () => {
      await page.mouse.move(at.x, at.y);
      await expect
        .poll(() => page.evaluate(([x, y]) => document.elementFromPoint(x as number, y as number)?.closest('[data-testid="agent-tile"]') !== null && document.getAnimations().every((a) => a.playState !== "running" || !(a.effect instanceof KeyframeEffect) || !a.effect.target?.matches('[data-testid="agent-tile"]')), [at.x, at.y]), { message: "the column rests under the pointer" })
        .toBe(true);
      await page.mouse.down();
    };
    const dragging = () => page.evaluate(() => document.documentElement.classList.contains("dragging"));

    await grab();
    await expect(page.locator(PINNED)).toHaveAttribute("data-dragging", /.+/);
    await page.mouse.move(at.x + 200, at.y, { steps: 4 });
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await expect(page.locator(PINNED)).not.toHaveAttribute("data-dragging", /.+/);
    expect(await dragging()).toBe(false);
    await page.mouse.up();
    await expect(page.locator(PINNED)).toHaveAttribute("data-order", order as string);

    await grab();
    await expect(page.locator(PINNED)).toHaveAttribute("data-dragging", /.+/);
    await page.evaluate(([x, y]) => window.dispatchEvent(new PointerEvent("pointermove", { clientX: (x as number) + 300, clientY: y as number, buttons: 0, pointerId: 1, pointerType: "mouse", bubbles: true })), [at.x, at.y]);
    await expect(page.locator(PINNED)).not.toHaveAttribute("data-dragging", /.+/);
    expect(await dragging()).toBe(false);
    await page.mouse.up();
    await expect(page.locator(PINNED)).toHaveAttribute("data-order", order as string);

    await grab();
    await page.evaluate(() => window.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })));
    await page.waitForTimeout(450);
    await expect(page.locator(PINNED), "a context menu cancels the pending long press").not.toHaveAttribute("data-dragging", /.+/);
    await page.mouse.up();
    expect(errors).toEqual([]);
    await context.close();
  });

  test("a selected session that does not exist says so and offers the way back to automatic", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    await generateOnce("team", dataDir);
    await page.goto(`${server!.origin}/#s=${encodeURIComponent("no-project/00000000-0000-0000-0000-000000000000")}`);
    const missing = page.locator('[data-testid="session-missing"]');
    await expect(missing).toBeVisible();
    await expect(missing).toContainText("Session nicht gefunden");
    await expect(page.locator(MASTER)).toHaveCount(0);
    await page.locator('[data-testid="session-auto"]').click();
    await expect(page.locator(MASTER)).toBeVisible();
    await expect(missing).toHaveCount(0);
    await expect(page.locator(`${LANE} ${TILE}`)).toHaveCount(3);
    expect(new URL(page.url()).hash).toBe("");

    await page.goto(`${server!.origin}/#s=${encodeURIComponent("not a valid key")}`);
    await page.reload();
    await expect(missing).toBeVisible();
    await page.keyboard.press("h");
    await page.locator('[data-lang="en"]').click();
    await page.keyboard.press("Escape");
    await expect(missing).toContainText("Session not found");
    expect(errors).toEqual([]);
    await context.close();
  });

  test("a narrow window keeps a lane column next to the master", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 620, height: 700 } });
    const page = await context.newPage();
    await openTeam(page);
    const master = await boxOf(page.locator(MASTER));
    const lane = await boxOf(page.locator(LANE));
    expect(lane.width).toBeGreaterThan(200);
    expect(master.width).toBeLessThan(620 / 2);
    const first = await boxOf(page.locator(`${LANE} ${TILE}`).first());
    expect(first.x).toBeGreaterThanOrEqual(master.x + master.width);
    expect(first.width).toBeGreaterThan(200);
    await context.close();
  });
});
