import { expect, test, type Page } from "@playwright/test";
import { MASTER, TILE, generateOnce, makeDataDir, removeDir, shot, startServer, trackPageErrors, writeProbeLine, type TestServer } from "./helpers";

const LANE = '[data-testid="agent-lane"]';
const PINNED = '[data-testid="pinned-group"]';

test.describe("interaction", () => {
  let dataDir = "";
  let server: TestServer | undefined;

  test.beforeEach(async () => {
    dataDir = makeDataDir("interaction");
    server = await startServer(dataDir);
  });

  test.afterEach(async () => {
    await server?.stop();
    removeDir(dataDir);
  });

  const pinnedOrder = async (page: Page) => ((await page.locator(PINNED).getAttribute("data-order")) ?? "").split(",").filter(Boolean);

  async function pinTwo(page: Page): Promise<string[]> {
    await generateOnce("team", dataDir);
    await page.goto(server!.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    await expect(page.locator(`${LANE} ${TILE}`)).toHaveCount(3);
    await page.locator(`${LANE} ${TILE} .pin-btn`).first().click();
    await expect(page.locator(`${PINNED} ${TILE}`)).toHaveCount(1);
    await page.locator(`${LANE} ${TILE} .pin-btn`).first().click();
    await expect(page.locator(`${PINNED} ${TILE}`)).toHaveCount(2);
    await page.waitForTimeout(500);
    await expect(page.locator(`${PINNED} ${TILE} .pin-btn svg.pin-icon-on`)).toHaveCount(2);
    await expect(page.locator(`${LANE} ${TILE} .pin-btn svg.pin-icon`)).toHaveCount(1);
    for (const theme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.waitForTimeout(150);
      const group = (await page.locator(PINNED).boundingBox()) as { x: number; y: number; width: number };
      await page.screenshot({ path: shot(`pin-icons-${theme}.png`), clip: { x: group.x + group.width - 260, y: Math.max(0, group.y - 4), width: 760, height: 44 } });
    }
    await page.emulateMedia({ colorScheme: "dark" });
    return pinnedOrder(page);
  }

  async function centerOf(page: Page, id: string, part: string): Promise<{ x: number; y: number; width: number }> {
    const box = (await page.locator(`${PINNED} ${TILE}[data-agent-id="${id}"] ${part}`).boundingBox()) as { x: number; y: number; width: number; height: number };
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, width: box.width };
  }

  test("long press and drag reorders pinned columns, the order survives a reload, Escape cancels", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    const before = await pinTwo(page);
    const [a, b] = before as [string, string];
    const tileWidth = ((await page.locator(`${PINNED} ${TILE}`).first().boundingBox()) as { width: number }).width;
    const pitch = tileWidth + 6;

    const quick = await centerOf(page, a, ".stream");
    await page.mouse.move(quick.x, quick.y);
    await page.mouse.down();
    await page.mouse.move(quick.x + 60, quick.y, { steps: 4 });
    await page.waitForTimeout(450);
    await expect(page.locator(PINNED)).not.toHaveAttribute("data-dragging", /.+/);
    await page.mouse.up();
    expect(await pinnedOrder(page)).toEqual(before);

    const start = await centerOf(page, a, ".stream");
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.waitForTimeout(450);
    await expect(page.locator(PINNED)).toHaveAttribute("data-dragging", a);
    await expect(page.locator(`${PINNED} ${TILE}[data-agent-id="${a}"]`)).toHaveClass(/tile-lifted/);
    await page.mouse.move(start.x + pitch * 0.8, start.y + 10, { steps: 10 });
    const slot = (await page.locator('[data-testid="drop-slot"]').boundingBox()) as { x: number };
    const groupBox = (await page.locator(PINNED).boundingBox()) as { x: number };
    await expect.poll(async () => Math.abs(((await page.locator('[data-testid="drop-slot"]').boundingBox()) as { x: number }).x - (groupBox.x + pitch))).toBeLessThanOrEqual(2);
    expect(slot.x).toBeGreaterThanOrEqual(groupBox.x - 1);
    await page.screenshot({ path: shot("pinned-drag-1920x1080.png") });
    await page.mouse.up();
    await expect.poll(() => pinnedOrder(page)).toEqual([b, a]);
    await expect(page.locator(PINNED)).not.toHaveAttribute("data-dragging", /.+/);

    await page.reload();
    await expect(page.locator(`${PINNED} ${TILE}`)).toHaveCount(2);
    expect(await pinnedOrder(page)).toEqual([b, a]);
    const domOrder = await page.locator(`${PINNED} ${TILE}`).evaluateAll((els) => els.map((e) => e.getAttribute("data-agent-id")));
    expect(domOrder).toEqual([b, a]);

    const head = await centerOf(page, b, ".tile-title");
    await page.mouse.move(head.x, head.y);
    await page.mouse.down();
    await page.waitForTimeout(450);
    await expect(page.locator(PINNED)).toHaveAttribute("data-dragging", b);
    await page.mouse.move(head.x + pitch, head.y, { steps: 6 });
    await page.keyboard.press("Escape");
    await expect(page.locator(PINNED)).not.toHaveAttribute("data-dragging", /.+/);
    await page.mouse.up();
    expect(await pinnedOrder(page)).toEqual([b, a]);

    await page.locator(`${PINNED} ${TILE}[data-agent-id="${b}"]`).focus();
    await page.keyboard.press("Alt+ArrowRight");
    await expect.poll(() => pinnedOrder(page)).toEqual([a, b]);
    await expect(page.locator(`${PINNED} ${TILE}[data-agent-id="${b}"]`)).toBeFocused();
    await page.keyboard.press("Alt+ArrowLeft");
    await expect.poll(() => pinnedOrder(page)).toEqual([b, a]);
    expect(errors).toEqual([]);
    await context.close();
  });

  test("tasks expand in place in the dock, several at once, and collapse independently", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    await generateOnce("team", dataDir);
    await page.goto(server!.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    const tabs = page.locator('[data-testid="task-tab"]');
    await expect(tabs).toHaveCount(2);
    for (const id of await page.locator(TILE).evaluateAll((els) => els.map((e) => e.getAttribute("data-agent-id") ?? ""))) expect(id.startsWith("task:"), "tasks are never columns").toBe(false);
    const first = tabs.nth(0);
    const second = tabs.nth(1);
    const details = page.locator('[data-testid="agent-dock"] [data-testid="task-detail"]');
    const detailOf = async (tab: typeof first) => details.and(page.locator(`[data-agent-id="${await tab.getAttribute("data-agent-id")}"]`));
    const box = async (loc: typeof first) => (await loc.boundingBox())!;
    const settle = () => page.waitForTimeout(260);
    const tilesBefore = await page.locator(TILE).evaluateAll((els) => els.map((e) => e.getBoundingClientRect().left + "/" + e.getBoundingClientRect().width));
    const dockBefore = await box(page.locator('[data-testid="agent-dock"]'));
    const secondBefore = await box(second);

    const command = ((await first.locator(".dock-title").textContent()) ?? "").trim();
    expect(command.length).toBeGreaterThan(0);
    await expect(first).toHaveAttribute("aria-expanded", "false");
    await first.focus();
    await page.keyboard.press("Enter");
    await expect(first).toHaveAttribute("aria-expanded", "true");
    const firstDetail = await detailOf(first);
    await expect(firstDetail).toBeVisible();
    await expect(firstDetail).toHaveAttribute("data-state", "open");
    await expect(firstDetail.locator('[data-testid="task-command"]')).toContainText(command);
    await expect(firstDetail).toContainText("Ausgabe wird nicht gelesen");
    await expect(firstDetail).toContainText("Gestartet von");
    await expect(first).toHaveAttribute("aria-controls", (await firstDetail.getAttribute("id")) ?? "missing");
    await expect(first).toBeFocused();

    await second.click();
    const secondDetail = await detailOf(second);
    await expect(secondDetail).toBeVisible();
    await expect(details).toHaveCount(2);
    await expect(first).toHaveAttribute("aria-expanded", "true");
    await expect(second).toHaveAttribute("aria-expanded", "true");
    await settle();

    const a = await box(firstDetail);
    const b = await box(secondDetail);
    const tabA = await box(first);
    const tabB = await box(second);
    expect(Math.abs(a.y - tabA.y), "first detail starts at its own row").toBeLessThanOrEqual(1);
    expect(Math.abs(b.y - tabB.y), "second detail starts at its own row").toBeLessThanOrEqual(1);
    expect(Math.abs(a.x + a.width - tabA.x), "first detail is attached to its tab").toBeLessThanOrEqual(1);
    expect(Math.abs(b.x + b.width - tabB.x), "second detail is attached to its tab").toBeLessThanOrEqual(1);
    expect(b.y, "details do not overlap").toBeGreaterThanOrEqual(a.y + a.height);
    expect(tabB.y, "the second row stays below the first").toBeGreaterThanOrEqual(secondBefore.y);
    expect(a.height).toBeGreaterThan(100);
    expect(await page.locator(TILE).evaluateAll((els) => els.map((e) => e.getBoundingClientRect().left + "/" + e.getBoundingClientRect().width)), "columns do not move").toEqual(tilesBefore);
    expect(await box(page.locator('[data-testid="agent-dock"]')), "the dock keeps its box").toEqual(dockBefore);
    await page.screenshot({ path: shot("task-detail-1920x1080.png") });

    await page.mouse.click(300, 400);
    await expect(details, "a click elsewhere keeps the details open").toHaveCount(2);

    await first.focus();
    await page.keyboard.press("Escape");
    await expect(first).toHaveAttribute("aria-expanded", "false");
    await expect(firstDetail).toHaveCount(0);
    await expect(first).toBeFocused();
    await expect(secondDetail).toBeVisible();
    await expect(second).toHaveAttribute("aria-expanded", "true");
    await settle();
    const tabBAfter = await box(second);
    const bAfter = await box(secondDetail);
    expect(Math.abs(tabBAfter.y - secondBefore.y), "the second row is back at its place").toBeLessThanOrEqual(1);
    expect(Math.abs(bAfter.y - tabBAfter.y)).toBeLessThanOrEqual(1);

    await second.focus();
    await page.keyboard.press("Space");
    await expect(details).toHaveCount(0);
    await page.keyboard.press("Space");
    await expect(secondDetail).toBeVisible();
    await secondDetail.getByRole("button", { name: "Schließen" }).click();
    await expect(details).toHaveCount(0);
    await expect(second).toBeFocused();

    await page.evaluate(() => document.documentElement.classList.add("no-anim"));
    await first.click();
    await expect(firstDetail).toBeVisible();
    await first.click();
    expect(await details.count(), "without animations the detail is removed at once").toBe(0);
    await page.evaluate(() => document.documentElement.classList.remove("no-anim"));
    expect(errors).toEqual([]);
    await context.close();
  });

  test("finished task cards open their detail right above the card, several at once", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    await generateOnce("team", dataDir);
    await page.goto(server!.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    const cards = page.locator('[data-testid="task-card"]');
    await expect(cards).toHaveCount(2);
    const details = page.locator('[data-testid="task-detail"]');
    const box = async (loc: typeof cards) => (await loc.boundingBox())!;
    for (let i = 0; i < 2; i += 1) await cards.nth(i).click();
    await expect(details).toHaveCount(2);
    await page.waitForTimeout(260);
    for (let i = 0; i < 2; i += 1) {
      const card = cards.nth(i);
      const detail = details.and(page.locator(`[data-agent-id="${await card.getAttribute("data-agent-id")}"]`));
      await expect(detail).toBeVisible();
      await expect(detail).toContainText("Exit-Code");
      const c = await box(card);
      const d = await box(detail);
      expect(Math.abs(d.x - c.x), "detail is aligned with its card").toBeLessThanOrEqual(1);
      expect(Math.abs(d.y + d.height + 4 - c.y), "detail sits right above its card").toBeLessThanOrEqual(1);
    }
    const one = await box(details.nth(0));
    const two = await box(details.nth(1));
    expect(Math.min(one.x + one.width, two.x + two.width), "card details do not overlap").toBeLessThanOrEqual(Math.max(one.x, two.x));
    await page.screenshot({ path: shot("task-card-detail-1920x1080.png") });

    await cards.nth(0).focus();
    await page.keyboard.press("Escape");
    await expect(details).toHaveCount(1);
    await expect(cards.nth(0)).toBeFocused();
    const parent = page.locator('[data-testid="task-parent"]');
    if ((await parent.count()) > 0) {
      await parent.first().click();
      await expect(page.locator(".tile-moved").first()).toBeVisible();
      await expect(details, "showing the parent keeps the detail open").toHaveCount(1);
    }
    await details.first().getByRole("button", { name: "Schließen" }).click();
    await expect(details).toHaveCount(0);
    expect(errors).toEqual([]);
    await context.close();
  });

  test("the stream stays at the bottom when long multi-line entries arrive, until the user scrolls up", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const sessions = await generateOnce("single", dataDir);
    const session = sessions[0]!;
    await page.goto(server!.origin);
    const stream = page.locator(`${MASTER} .stream`);
    await expect(stream).toBeVisible();
    await page.waitForTimeout(800);
    const gap = () => stream.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
    const paragraph = "Dies ist ein langer Absatz mit ganz normalem Fliesstext, der mehrfach umbricht und Platz braucht. ";
    for (let i = 0; i < 5; i++) {
      const text = `Probe ${i}\n\n${paragraph.repeat(8)}\n\n${paragraph.repeat(7)}\nEnde ${i}`;
      expect(text.length).toBeGreaterThan(1400);
      writeProbeLine({ target: dataDir, projectDir: session.projectDir, sessionId: session.sessionId, text });
      await expect(stream).toContainText(`Ende ${i}`, { timeout: 10_000 });
      await expect.poll(gap, { timeout: 3000 }).toBeLessThanOrEqual(2);
      await page.waitForTimeout(150);
      expect(await gap()).toBeLessThanOrEqual(2);
    }
    const last = stream.locator(".ln").last();
    expect(await last.evaluate((el) => getComputedStyle(el).whiteSpace)).toBe("pre-wrap");
    await stream.hover();
    await page.mouse.wheel(0, -600);
    await expect.poll(gap).toBeGreaterThan(100);
    writeProbeLine({ target: dataDir, projectDir: session.projectDir, sessionId: session.sessionId, text: `Nachzuegler\n${paragraph.repeat(6)}` });
    await expect(stream).toContainText("Nachzuegler", { timeout: 10_000 });
    expect(await gap(), "scrolled up: the view is not pulled down").toBeGreaterThan(100);
    await context.close();
  });

  test("card and dock hover is a subtle shift in both themes, the more card fans out", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await generateOnce("workflow150", dataDir);
    await page.goto(server!.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    const card = page.locator('[data-testid="agent-strip"]').first();
    await expect(card).toBeVisible();
    const luminance = (rgb: string) => {
      const [r, g, b] = (rgb.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => Number(v) / 255) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const paper = (target: typeof card) => target.locator(".kcard-body").evaluate((el) => getComputedStyle(el).backgroundColor);
    const more = page.locator('[data-testid="drawer-more"]');
    const drawer = page.locator('[data-testid="strip-area"]');
    for (const theme of ["dark", "light"] as const) {
      if (theme === "light") await page.emulateMedia({ colorScheme: "light" });
      await page.mouse.move(4, 4);
      await page.waitForTimeout(250);
      const plain = luminance(await paper(card));
      const heightBefore = ((await drawer.boundingBox()) as { height: number }).height;
      await card.hover();
      await page.waitForTimeout(250);
      const hovered = luminance(await paper(card));
      expect(Math.abs(hovered - plain), `${theme}: hover changes the fill`).toBeGreaterThan(0.005);
      expect(Math.abs(hovered - plain), `${theme}: hover stays subtle`).toBeLessThan(0.07);
      const box = (await drawer.boundingBox()) as { x: number; y: number; width: number; height: number };
      await page.screenshot({ path: shot(`card-hover-${theme}.png`), clip: { x: 0, y: Math.max(0, box.y - 20), width: 760, height: Math.min(900 - Math.max(0, box.y - 20), box.height + 20) } });
      await more.hover();
      await page.waitForTimeout(300);
      const fan = await more.locator(".kcard-layer-2").evaluate((el) => getComputedStyle(el).transform);
      expect(fan, `${theme}: back layer rises straight up`).toBe("matrix(1, 0, 0, 1, 8, -18)");
      expect(((await drawer.boundingBox()) as { height: number }).height, "no layout shift").toBe(heightBefore);
      const moreBox = (await more.boundingBox()) as { x: number; y: number; width: number; height: number };
      await page.screenshot({ path: shot(`more-hover-${theme}.png`), clip: { x: Math.max(0, moreBox.x - 40), y: Math.max(0, moreBox.y - 40), width: moreBox.width + 80, height: Math.min(900 - Math.max(0, moreBox.y - 40), moreBox.height + 60) } });
    }
    await page.keyboard.press("m");
    await page.mouse.move(4, 4);
    await more.hover();
    await page.waitForTimeout(100);
    expect(await more.locator(".kcard-layer-2").evaluate((el) => getComputedStyle(el).transform), "no movement without animation").toBe("matrix(1, 0, 0, 1, 8, -8)");
    await context.close();
  });

  test("the lane glides to the next column without overshoot and settles on a column start", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await generateOnce("workflow16", dataDir);
    await page.goto(server!.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    const lane = page.locator(LANE);
    await expect(page.locator(`${LANE} ${TILE}`).first()).toBeVisible();
    await page.mouse.move(4, 4);
    const pitch = ((await page.locator(`${LANE} ${TILE}`).first().boundingBox()) as { width: number }).width + 6;
    const left = () => lane.evaluate((el) => el.scrollLeft);
    await lane.focus();
    await page.keyboard.press("ArrowRight");
    const samples: number[] = [];
    for (let i = 0; i < 12; i++) {
      samples.push(await left());
      await page.waitForTimeout(40);
    }
    await expect.poll(left).toBeGreaterThanOrEqual(pitch - 1);
    const end = await left();
    expect(Math.abs(end - pitch)).toBeLessThanOrEqual(1);
    for (let i = 1; i < samples.length; i++) expect(samples[i] as number, "monotonic, no bounce").toBeGreaterThanOrEqual((samples[i - 1] as number) - 0.5);
    expect(Math.max(...samples), "no overshoot").toBeLessThanOrEqual(pitch + 1);
    expect(samples.some((v) => v > 2 && v < pitch - 2), "the movement is eased, not a jump").toBe(true);

    const box = (await lane.boundingBox()) as { x: number; y: number; width: number; height: number };
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 6; i++) {
      await page.mouse.wheel(40, 0);
      await page.waitForTimeout(16);
    }
    await page.waitForTimeout(900);
    const settled = await left();
    expect(settled).toBeGreaterThan(pitch);
    expect(Math.abs(settled / pitch - Math.round(settled / pitch)) * pitch, "settles on a column start").toBeLessThanOrEqual(1);

    await page.keyboard.press("m");
    await page.mouse.move(4, 4);
    await lane.focus();
    const from = await left();
    await page.keyboard.press("ArrowRight");
    expect(Math.abs((await left()) - (from + pitch)), "instant without animation").toBeLessThanOrEqual(1);
    await context.close();
  });
  type Rect = { id: string; x: number; right: number; pinned: boolean };

  const rects = (page: Page) =>
    page.locator(TILE).evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { id: el.getAttribute("data-agent-id") ?? "", x: r.left, right: r.right, pinned: el.getAttribute("data-pinned") === "true" };
      })
    ) as Promise<Rect[]>;

  const laneOrder = async (page: Page) => ((await page.locator(LANE).getAttribute("data-order")) ?? "").split(",").filter(Boolean);

  async function openWorkflow(page: Page): Promise<void> {
    await generateOnce("workflow16", dataDir);
    await page.goto(server!.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    await expect(page.locator(`${LANE} ${TILE}`).first()).toBeVisible();
    await expect(page.locator(`${TILE}[data-status="done"], ${TILE}[data-status="failed"]`)).toHaveCount(0, { timeout: 15_000 });
    await page.mouse.move(4, 4);
    await page.waitForTimeout(5500);
  }

  async function trace(page: Page, action: () => Promise<void>, ms = 700): Promise<Record<string, { min: number; max: number; last: number }>> {
    await page.evaluate((duration) => {
      const out: Record<string, { min: number; max: number; last: number }> = {};
      const started = performance.now();
      const lane = document.querySelector('[data-testid="agent-lane"]') as HTMLElement;
      const frame = () => {
        const clip = lane.getBoundingClientRect();
        for (const el of document.querySelectorAll<HTMLElement>('[data-testid="agent-tile"]')) {
          const r = el.getBoundingClientRect();
          if (el.closest('[data-testid="agent-lane"]') && (r.right < clip.left || r.left > clip.right)) continue;
          const id = el.dataset["agentId"] ?? "";
          const cur = out[id] ?? { min: r.left, max: r.left, last: r.left };
          out[id] = { min: Math.min(cur.min, r.left), max: Math.max(cur.max, r.left), last: r.left };
        }
        if (performance.now() - started < duration) requestAnimationFrame(frame);
        else (window as unknown as { traceDone: unknown }).traceDone = out;
      };
      (window as unknown as { traceDone: unknown }).traceDone = null;
      requestAnimationFrame(frame);
    }, ms);
    await action();
    await page.waitForFunction(() => (window as unknown as { traceDone: unknown }).traceDone !== null);
    return page.evaluate(() => (window as unknown as { traceDone: Record<string, { min: number; max: number; last: number }> }).traceDone);
  }

  async function expectCleanStart(page: Page, label: string): Promise<void> {
    await page.waitForTimeout(450);
    await expect
      .poll(
        async () => {
          const lane = (await page.locator(LANE).boundingBox()) as { x: number };
          const cut = (await rects(page)).filter((r) => !r.pinned && r.x < lane.x - 1 && r.right > lane.x + 1);
          return cut.length;
        },
        { message: `${label}: no lane column is cut off at the left edge` }
      )
      .toBe(0);
    const lane = (await page.locator(LANE).boundingBox()) as { x: number };
    const first = (await rects(page)).filter((r) => !r.pinned && r.right > lane.x + 1).sort((a, b) => a.x - b.x)[0] as Rect;
    expect(Math.abs(first.x - lane.x), `${label}: the first visible column starts at the lane edge`).toBeLessThanOrEqual(1);
    const master = (await page.locator(MASTER).boundingBox()) as { x: number; width: number };
    expect(first.x, `${label}: clear of the master`).toBeGreaterThanOrEqual(master.x + master.width);
    if ((await page.locator(PINNED).count()) > 0) {
      const group = (await page.locator(PINNED).boundingBox()) as { x: number; width: number };
      expect(first.x, `${label}: clear of the pinned group`).toBeGreaterThanOrEqual(group.x + group.width);
    }
  }

  test("pinning moves the pinned column and the columns in between, nothing else", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    await openWorkflow(page);
    const order = await laneOrder(page);
    const before = new Map((await rects(page)).map((r) => [r.id, r]));
    const lane = (await page.locator(LANE).boundingBox()) as { x: number; width: number };
    const target = order[1] as string;
    const pitch = (before.get(order[1] as string) as Rect).x - (before.get(order[0] as string) as Rect).x;
    const seen = await trace(page, () => page.locator(`${TILE}[data-agent-id="${target}"] .pin-btn`).click());
    await expect(page.locator(`${PINNED} ${TILE}[data-agent-id="${target}"]`)).toBeVisible();
    const kept = new Set(await laneOrder(page));
    expect((await laneOrder(page)).join(","), "the automatic order is untouched by a pin").toBe(order.filter((id) => id !== target && kept.has(id)).join(","));
    const after = new Map((await rects(page)).map((r) => [r.id, r]));
    expect(Math.abs((after.get(target) as Rect).x - lane.x), "the pinned column lands next to the master").toBeLessThanOrEqual(1);
    for (const id of order.slice(0, 1)) {
      const from = (before.get(id) as Rect).x;
      expect(Math.abs((after.get(id) as Rect).x - (from + pitch)), "columns in between shift by one slot").toBeLessThanOrEqual(1);
      expect((seen[id] as { min: number }).min, "no detour to the left").toBeGreaterThanOrEqual(from - 1);
      expect((seen[id] as { max: number }).max, "no overshoot").toBeLessThanOrEqual(from + pitch + 1);
    }
    const still = order.slice(2).filter((id) => before.has(id) && (before.get(id) as Rect).x < lane.x + lane.width);
    expect(still.length).toBeGreaterThan(0);
    for (const id of still) {
      const from = (before.get(id) as Rect).x;
      const s = seen[id] as { min: number; max: number };
      expect(Math.max(Math.abs(s.min - from), Math.abs(s.max - from)), `column ${id} right of the pinned one never moves`).toBeLessThanOrEqual(1);
    }
    const moving = seen[target] as { min: number; max: number };
    expect(moving.max - moving.min, "the pinned column travels").toBeGreaterThanOrEqual(pitch - 1);
    await expectCleanStart(page, "after pin");
    expect(errors).toEqual([]);
    await context.close();
  });

  test("after unpin, minimise and scrolling the first lane column is never cut off by master or pinned group", async ({ browser }) => {
    for (const width of [1440, 1700, 1920]) {
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      const page = await context.newPage();
      await openWorkflow(page);
      const lane = page.locator(LANE);
      const pins = width >= 1700 ? 2 : 1;
      for (let i = 0; i < pins; i++) {
        const count = await page.locator(`${PINNED} ${TILE}`).count();
        await page.locator(`${LANE} ${TILE} .pin-btn`).nth(1).click();
        await expect(page.locator(`${PINNED} ${TILE}`)).toHaveCount(count + 1);
      }
      await expectCleanStart(page, `${width} pinned`);
      await lane.focus();
      await page.keyboard.press("End");
      await page.waitForTimeout(700);
      await expectCleanStart(page, `${width} at the end`);
      for (let left = pins - 1; left >= 0; left--) {
        await page.locator(`${PINNED} ${TILE} .pin-btn`).first().click();
        await expect(page.locator(`${PINNED} ${TILE}`)).toHaveCount(left);
        await expectCleanStart(page, `${width} after unpin, ${left} still pinned`);
        await lane.focus();
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("End");
        await page.waitForTimeout(700);
        await expectCleanStart(page, `${width} at the end, ${left} pinned`);
      }
      await expect(page.locator(PINNED)).toHaveCount(0);
      await lane.focus();
      await page.keyboard.press("End");
      await page.waitForTimeout(700);
      const box = (await lane.boundingBox()) as { x: number; y: number; width: number; height: number };
      await page.locator(`${LANE} ${TILE}:visible .ctl-min`).last().click();
      await page.waitForTimeout(500);
      await expectCleanStart(page, `${width} after minimise`);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(-130, 0);
      await page.waitForTimeout(900);
      await expectCleanStart(page, `${width} after a wheel scroll`);
      await page.mouse.move(4, 4);

      const nav = (await page.locator(".lane-nav").boundingBox()) as { x: number; y: number; width: number; height: number };
      const parts = await page.locator(`${TILE}, ${MASTER}, ${TILE} [data-testid="status-line"], ${MASTER} [data-testid="status-line"]`).evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((r) => ({ x: r.left, y: r.top, right: r.right, bottom: r.bottom })));
      expect(parts.length).toBeGreaterThan(4);
      for (const p of parts) {
        const overlaps = p.x < nav.x + nav.width && p.right > nav.x && p.y < nav.y + nav.height && p.bottom > nav.y;
        expect(overlaps, `${width}: the lane navigation does not cover a column or its status line`).toBe(false);
      }
      if (width === 1440) await page.screenshot({ path: shot("lane-nav-row-1440x900.png") });
      await context.close();
    }
  });

  test("a click on the column title neither closes nor collapses the column", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    await generateOnce("team", dataDir);
    await page.goto(server!.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    const strip = page.locator('[data-testid="agent-strip"][data-status="done"], [data-testid="agent-strip"][data-status="failed"]').first();
    const id = (await strip.getAttribute("data-agent-id")) as string;
    await strip.click();
    const tile = page.locator(`${TILE}[data-agent-id="${id}"]`);
    await expect(tile).toBeVisible();
    await expect(tile.locator('.tile-head[role="button"], .tile-head [role="button"]')).toHaveCount(0);
    for (const part of [".tile-title", ".chip", ".tile-sub"]) {
      await tile.locator(part).first().click();
      await page.waitForTimeout(350);
      await expect(tile, `click on ${part}`).toBeVisible();
    }
    const active = page.locator(`${LANE} ${TILE}[data-status="running"]`).first();
    const activeId = (await active.getAttribute("data-agent-id")) as string;
    await active.locator(".tile-title").click();
    await page.waitForTimeout(350);
    await expect(page.locator(`${LANE} ${TILE}[data-agent-id="${activeId}"]`)).toBeVisible();
    await expect(page.locator('[data-testid="dock-tab"]')).toHaveCount(0);
    expect(await active.locator('[data-testid="tile-grip"]').evaluate((el) => getComputedStyle(el).cursor)).toBe("grab");
    await context.close();
  });

  test("dragging the chip reorders pinned columns at once, pins a lane column at the drop position and unpins when dragged out", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    const [a, b] = (await pinTwo(page)) as [string, string];
    const pitch = ((await page.locator(`${PINNED} ${TILE}`).first().boundingBox()) as { width: number }).width + 6;
    const chip = await centerOf(page, a, ".chip");
    await page.mouse.move(chip.x, chip.y);
    await page.mouse.down();
    await page.mouse.move(chip.x + 12, chip.y, { steps: 2 });
    await expect(page.locator(PINNED), "no long press needed on the handle").toHaveAttribute("data-dragging", a);
    await expect(page.locator(`${PINNED} ${TILE}[data-agent-id="${a}"]`)).toHaveClass(/tile-lifted/);
    await page.mouse.move(chip.x + pitch * 0.8, chip.y, { steps: 6 });
    await expect(page.locator('[data-testid="drop-slot"]')).toBeVisible();
    await page.mouse.up();
    await expect.poll(() => pinnedOrder(page)).toEqual([b, a]);
    await expect(page.locator(`${PINNED} ${TILE}`)).toHaveCount(2);
    await page.waitForTimeout(450);

    const laneTile = page.locator(`${LANE} ${TILE}`).first();
    const c = (await laneTile.getAttribute("data-agent-id")) as string;
    const grip = (await laneTile.locator(".tile-title").boundingBox()) as { x: number; y: number; width: number; height: number };
    const group = (await page.locator(PINNED).boundingBox()) as { x: number };
    await page.mouse.move(grip.x + 10, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x - 30, grip.y + grip.height / 2, { steps: 3 });
    await expect(page.locator(PINNED)).toHaveAttribute("data-dragging", c);
    await expect(page.locator('[data-testid="drag-ghost"]')).toBeVisible();
    await page.mouse.move(group.x + pitch + 20, grip.y + 30, { steps: 8 });
    await expect(page.locator(PINNED)).toHaveAttribute("data-drop", "1");
    await page.screenshot({ path: shot("lane-drag-pin-1920x1080.png") });
    await page.mouse.up();
    await expect.poll(() => pinnedOrder(page)).toEqual([b, c, a]);
    await expect(page.locator(`${LANE} ${TILE}[data-agent-id="${c}"]`)).toHaveCount(0);
    await page.waitForTimeout(450);

    const out = await centerOf(page, a, ".chip");
    await page.mouse.move(out.x, out.y);
    await page.mouse.down();
    await page.mouse.move(out.x + pitch * 0.9, out.y, { steps: 8 });
    await expect(page.locator(PINNED)).toHaveAttribute("data-drop", "lane");
    await page.mouse.up();
    await expect.poll(() => pinnedOrder(page)).toEqual([b, c]);
    await expect(page.locator(`${LANE} ${TILE}[data-agent-id="${a}"]`)).toBeVisible();
    await page.reload();
    await expect(page.locator(`${PINNED} ${TILE}`)).toHaveCount(2);
    expect(await pinnedOrder(page)).toEqual([b, c]);

    await page.locator(`${PINNED} ${TILE} .pin-btn`).first().click();
    await page.locator(`${PINNED} ${TILE} .pin-btn`).first().click();
    await expect(page.locator(PINNED)).toHaveCount(0);
    await page.waitForTimeout(450);
    const lone = page.locator(`${LANE} ${TILE}`).nth(1);
    const d = (await lone.getAttribute("data-agent-id")) as string;
    const handle = (await lone.locator(".chip").boundingBox()) as { x: number; y: number; width: number; height: number };
    const laneBox = (await page.locator(LANE).boundingBox()) as { x: number };
    await page.mouse.move(handle.x + 4, handle.y + 4);
    await page.mouse.down();
    await page.mouse.move(handle.x - 40, handle.y + 4, { steps: 3 });
    await page.mouse.move(laneBox.x + 30, handle.y + 20, { steps: 8 });
    await expect(page.locator('[data-testid="drop-slot"]')).toBeVisible();
    await page.mouse.up();
    await expect.poll(() => pinnedOrder(page)).toEqual([d]);
    expect(errors).toEqual([]);
    await context.close();
  });

  test("a new agent column draws in, only the columns that make room move, and it works without animation", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    const sessions = await generateOnce("single", dataDir);
    const session = sessions[0]!;
    await page.goto(server!.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    await expect(page.locator(LANE)).toBeVisible();
    await page.mouse.move(4, 4);
    await page.waitForTimeout(2000);
    await page.evaluate(() => {
      const w = window as unknown as { enterSeen: Record<string, string[]> };
      w.enterSeen = {};
      new MutationObserver(() => {
        for (const el of document.querySelectorAll<HTMLElement>('[data-testid="agent-tile"]')) {
          const id = el.dataset["agentId"] ?? "";
          if (w.enterSeen[id]) continue;
          w.enterSeen[id] = el.getAnimations().flatMap((a) => Object.keys((a.effect as KeyframeEffect).getKeyframes()[0] ?? {}));
        }
      }).observe(document.body, { childList: true, subtree: true });
    });
    const enterKeys = (id: string) => page.evaluate((key) => (window as unknown as { enterSeen: Record<string, string[]> }).enterSeen[key] ?? [], id);
    const add = (agentId: string, text: string) => writeProbeLine({ target: dataDir, projectDir: session.projectDir, sessionId: session.sessionId, agentId, text });
    const [first, second, third] = ["afeedc0de00000001", "afeedc0de00000002", "afeedc0de00000003"] as const;

    add(first, "Erster Agent meldet sich");
    await expect(page.locator(`${LANE} ${TILE}[data-agent-id="${first}"]`)).toContainText("Erster Agent meldet sich", { timeout: 10_000 });
    expect(await enterKeys(first), "the first column draws in with a clip").toContain("clipPath");
    await page.waitForTimeout(600);
    expect(await page.locator(TILE).evaluateAll((els) => els.reduce((n, el) => n + el.getAnimations().length, 0)), "the entrance is over quickly").toBe(0);

    const lane = (await page.locator(LANE).boundingBox()) as { x: number; width: number };
    const from = ((await rects(page)).find((r) => r.id === first) as Rect).x;
    const seen = await trace(
      page,
      async () => {
        add(second, "Zweiter Agent meldet sich");
        await expect(page.locator(`${LANE} ${TILE}[data-agent-id="${second}"]`)).toHaveCount(1, { timeout: 10_000 });
      },
      3000
    );
    expect(await enterKeys(second)).toContain("clipPath");
    const order = await laneOrder(page);
    const now = new Map((await rects(page)).map((r) => [r.id, r]));
    const pitch = Math.abs((now.get(first) as Rect).x - (now.get(second) as Rect).x);
    const to = lane.x + order.indexOf(first) * pitch;
    expect(Math.abs((now.get(first) as Rect).x - to)).toBeLessThanOrEqual(1);
    const path = seen[first] as { min: number; max: number };
    expect(path.min, "the existing column only moves towards its new slot").toBeGreaterThanOrEqual(Math.min(from, to) - 1);
    expect(path.max).toBeLessThanOrEqual(Math.max(from, to) + 1);
    const fresh = seen[second] as { min: number; max: number };
    expect(fresh.max - fresh.min, "the new column appears in place").toBeLessThanOrEqual(1);
    await expectCleanStart(page, "after a new agent");
    await page.screenshot({ path: shot("new-agent-1920x1080.png") });

    await page.keyboard.press("m");
    await expect(page.locator("html")).toHaveClass(/no-anim/);
    add(third, "Dritter Agent meldet sich");
    await expect(page.locator(`${LANE} ${TILE}[data-agent-id="${third}"]`)).toHaveCount(1, { timeout: 10_000 });
    expect(await enterKeys(third), "no entrance animation when animations are off").toEqual([]);
    expect(await page.locator(TILE).evaluateAll((els) => els.reduce((n, el) => n + el.getAnimations().length, 0))).toBe(0);
    expect(errors).toEqual([]);
    await context.close();
  });

  test("the master minimises to a slim rail, the lane gains the width, restore and the shortcut work, nothing overlaps", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    await openWorkflow(page);
    const master = page.locator(MASTER);
    const lane = page.locator(LANE);
    const box = async (target: typeof master) => (await target.boundingBox()) as { x: number; y: number; width: number; height: number };
    const wide = await box(master);
    const laneBefore = await box(lane);
    await page.locator(`${LANE} ${TILE} .pin-btn`).first().click();
    await expect(page.locator(`${PINNED} ${TILE}`)).toHaveCount(1);
    await expectCleanStart(page, "pinned, master wide");
    await lane.focus();
    await page.keyboard.press("End");
    await page.waitForTimeout(700);

    const still = await trace(page, () => page.locator('[data-testid="master-minimize"]').click());
    await expect(master).toHaveAttribute("data-minimized", "true");
    await expect(page.locator('[data-testid="master-restore"]')).toBeFocused();
    await page.waitForTimeout(450);
    const rail = await box(master);
    expect(rail.width, "the rail is slim").toBeLessThanOrEqual(32);
    expect(Math.abs(rail.x - wide.x)).toBeLessThanOrEqual(0.5);
    expect(rail.height).toBeGreaterThan(wide.height - 12);
    await expect(master).toContainText("MASTER");
    const group = await box(page.locator(PINNED));
    expect(Math.abs(group.x - (rail.x + rail.width + 6)), "the pinned group follows the rail").toBeLessThanOrEqual(1);
    const laneAfter = await box(lane);
    expect(laneAfter.width - (laneBefore.width - (group.width + 6)), "the lane gains the freed width").toBeGreaterThan(wide.width - rail.width - 2);
    expect(Math.abs(laneAfter.x + laneAfter.width - (laneBefore.x + laneBefore.width)), "the right edge stays").toBeLessThanOrEqual(1);
    await expectCleanStart(page, "master minimised");
    for (const path of Object.values(still)) expect(path.max - path.min, "columns travel at most the freed width").toBeLessThanOrEqual(wide.width + laneBefore.width);
    const tiles = await rects(page);
    for (const t of tiles) if (t.right > rail.x + rail.width + 1) expect(t.pinned ? t.x : Math.max(t.x, laneAfter.x), "no column under the rail").toBeGreaterThanOrEqual(rail.x + rail.width);
    const nav = page.locator(".lane-nav");
    if ((await nav.count()) > 0) {
      const n = await box(nav);
      expect(n.y, "the navigation stays below the rail").toBeGreaterThanOrEqual(rail.y + rail.height - 1);
    }
    await page.screenshot({ path: shot("master-rail-1440x900.png") });

    await page.reload();
    await expect(master).toHaveAttribute("data-minimized", "true");
    await expect(page.locator(`${LANE} ${TILE}`).first()).toBeVisible();
    expect((await box(master)).width, "the state survives a reload").toBeLessThanOrEqual(32);
    await page.waitForTimeout(1500);

    await page.locator('[data-testid="master-restore"]').click();
    await expect(master).toHaveAttribute("data-minimized", "false");
    await page.waitForTimeout(450);
    expect(Math.abs((await box(master)).width - wide.width)).toBeLessThanOrEqual(1);
    await expect(master.locator(".stream")).toBeVisible();
    await expectCleanStart(page, "master restored");

    await page.mouse.move(4, 4);
    await page.locator("body").click({ position: { x: 4, y: 4 } });
    await page.keyboard.press("1");
    await expect(master).toHaveAttribute("data-minimized", "true");
    await page.waitForTimeout(450);
    await page.keyboard.press("m");
    await expect(page.locator("html")).toHaveClass(/no-anim/);
    await page.keyboard.press("1");
    await expect(master).toHaveAttribute("data-minimized", "false");
    expect(await page.locator(`${TILE}, ${MASTER}`).evaluateAll((els) => els.reduce((n, el) => n + el.getAnimations().length, 0)), "no animation when animations are off").toBe(0);
    await expectCleanStart(page, "restored without animation");
    expect(errors).toEqual([]);
    await context.close();
  });

  type Cell = { id: string; x: number; y: number; w: number; h: number; pinned: boolean };

  const cells = (page: Page) =>
    page.locator(TILE).evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { id: el.getAttribute("data-agent-id") ?? "", x: r.left, y: r.top, w: r.width, h: r.height, pinned: el.getAttribute("data-pinned") === "true" };
      })
    ) as Promise<Cell[]>;

  async function expectGrid(page: Page, rows: number, colWidth: number, label: string): Promise<void> {
    await page.waitForTimeout(450);
    await expect(page.locator(".app")).toHaveAttribute("data-rows", String(rows));
    await expect(page.locator(LANE)).toHaveAttribute("data-rows", String(rows));
    const lane = (await page.locator(LANE).boundingBox()) as { x: number; y: number; width: number; height: number };
    const master = (await page.locator(MASTER).boundingBox()) as { x: number; y: number; width: number; height: number };
    const all = await cells(page);
    const byId = new Map(all.map((c) => [c.id, c]));
    for (const c of all) expect(Math.abs(c.w - colWidth), `${label}: the column width is the same as in standard mode`).toBeLessThanOrEqual(0.5);
    const order = await laneOrder(page);
    const pitch = colWidth + 6;
    const scrolled = await page.locator(LANE).evaluate((el) => el.scrollLeft);
    const full = (master.height - (rows - 1) * 6) / rows;
    let checked = 0;
    order.forEach((id, i) => {
      const c = byId.get(id);
      if (!c) return;
      const col = Math.floor(i / rows);
      const inCol = Math.min(rows, order.length - col * rows);
      const height = (master.height - (inCol - 1) * 6) / inCol;
      expect(Math.abs(c.x - (lane.x + col * pitch - scrolled)), `${label}: lane index ${i} sits in column ${col}`).toBeLessThanOrEqual(1);
      expect(Math.abs(c.y - (master.y + (i % rows) * (height + 6))), `${label}: lane index ${i} sits in row ${i % rows}`).toBeLessThanOrEqual(1);
      expect(Math.abs(c.h - height), `${label}: tiles share the column height`).toBeLessThanOrEqual(1);
      checked += 1;
    });
    expect(checked).toBeGreaterThanOrEqual(rows);
    const visible = all.filter((c) => !c.pinned && c.x >= lane.x - 1 && c.x + c.w <= lane.x + lane.width + 1);
    const perColumn = new Map<number, number>();
    for (const c of visible) perColumn.set(Math.round(c.x), (perColumn.get(Math.round(c.x)) ?? 0) + 1);
    expect(perColumn.size).toBeGreaterThanOrEqual(1);
    const lastColumn = lane.x + (Math.ceil(order.length / rows) - 1) * pitch - scrolled;
    for (const [x, n] of perColumn) if (Math.abs(x - lastColumn) > 1) expect(n, `${label}: ${rows} tiles per column`).toBe(rows);
    const pins = await pinnedOrder(page);
    pins.forEach((id, i) => {
      const c = byId.get(id) as Cell;
      const col = Math.floor(i / rows);
      const inCol = Math.min(rows, pins.length - col * rows);
      const height = (master.height - (inCol - 1) * 6) / inCol;
      expect(Math.abs(c.x - (master.x + master.width + 6 + col * pitch)), `${label}: pinned ${i} fills column ${col} next to the master`).toBeLessThanOrEqual(1);
      expect(Math.abs(c.y - (master.y + (i % rows) * (height + 6))), `${label}: pinned ${i} fills top to bottom`).toBeLessThanOrEqual(1);
      expect(c.x + c.w, `${label}: pinned before the lane`).toBeLessThanOrEqual(lane.x + 1);
    });
    const shown = all.filter((c) => c.pinned || (c.x >= lane.x - 1 && c.x < lane.x + lane.width - 1));
    for (const a of shown) {
      for (const b of shown) {
        if (a.id >= b.id) continue;
        const overlap = a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1;
        expect(overlap, `${label}: tiles ${a.id} and ${b.id} do not overlap`).toBe(false);
      }
    }
    if (rows > 1) expect(full).toBeLessThan(master.height * 0.55);
  }

  test("key v cycles standard, two rows and three rows: column-major tiling with pins first, same column width, persisted", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    await openWorkflow(page);
    const lane = page.locator(LANE);
    let colWidth = ((await page.locator(`${LANE} ${TILE}`).first().boundingBox()) as { width: number }).width;
    for (let i = 0; i < 2; i++) {
      await page.locator(`${LANE} ${TILE} .pin-btn`).first().click();
      await expect(page.locator(`${PINNED} ${TILE}`)).toHaveCount(i + 1);
      await page.waitForTimeout(400);
    }
    const pinsBefore = await pinnedOrder(page);
    const orderBefore = await laneOrder(page);
    await expectGrid(page, 1, colWidth, "standard");
    await page.mouse.move(4, 4);

    const moved = await trace(page, () => page.keyboard.press("v"));
    expect(Object.values(moved).some((m) => m.max - m.min > 20), "switching the mode moves tiles, it does not just jump").toBe(true);
    await expect(page.locator('[data-testid="view-toggle"]')).toHaveAttribute("data-rows", "2");
    await expectGrid(page, 2, colWidth, "two rows");
    expect(await pinnedOrder(page)).toEqual(pinsBefore);
    expect((await laneOrder(page)).join(",")).toBe(orderBefore.join(","));
    const total = orderBefore.length;
    const laneBox = (await lane.boundingBox()) as { x: number; y: number; width: number; height: number };
    const columnsShown = Math.max(1, Math.round((laneBox.width + 6) / (colWidth + 6)));
    await expect(page.locator('[data-testid="lane-count"]')).toHaveText(new RegExp(`^1–${Math.min(total, columnsShown * 2)}\\s*/\\s*${total} Agents$`));
    await expect(lane).toHaveAttribute("data-columns", String(Math.ceil(total / 2)));
    await lane.focus();
    await page.keyboard.press("ArrowRight");
    await expect(lane).toHaveAttribute("data-first", "1");
    await page.waitForTimeout(500);
    await expectCleanStart(page, "two rows scrolled");
    await expectGrid(page, 2, colWidth, "two rows, one column on");
    await page.keyboard.press("ArrowLeft");
    await expect(lane).toHaveAttribute("data-first", "0");
    await page.waitForTimeout(500);
    await page.screenshot({ path: shot("grid-2-rows-1920x1080.png") });

    const source = page.locator(`${LANE} ${TILE}`).nth(1);
    const dragged = (await source.getAttribute("data-agent-id")) as string;
    const grip = (await source.locator(".chip").boundingBox()) as { x: number; y: number; width: number; height: number };
    const group = (await page.locator(PINNED).boundingBox()) as { x: number; y: number; width: number; height: number };
    await page.mouse.move(grip.x + 4, grip.y + 4);
    await page.mouse.down();
    await page.mouse.move(grip.x - 40, grip.y + 4, { steps: 3 });
    await page.mouse.move(group.x + 40, group.y + 30, { steps: 8 });
    await expect(page.locator(PINNED)).toHaveAttribute("data-drop", "0");
    await page.mouse.up();
    await expect.poll(() => pinnedOrder(page)).toEqual([dragged, ...pinsBefore]);
    await expectGrid(page, 2, colWidth, "two rows after a drag pin");
    await page.locator(`${LANE} ${TILE}:visible .ctl-min`).first().click();
    await expect(page.locator('[data-testid="dock-tab"]')).toHaveCount(1);
    const measured = async () => {
      await page.waitForTimeout(450);
      return ((await page.locator(`${LANE} ${TILE}`).first().boundingBox()) as { width: number }).width;
    };
    colWidth = await measured();
    await expectGrid(page, 2, colWidth, "two rows after minimise, the dock takes its strip");
    await page.mouse.move(4, 4);
    await page.locator("body").click({ position: { x: 4, y: 4 } });

    await page.keyboard.press("v");
    colWidth = await measured();
    await expectGrid(page, 3, colWidth, "three rows");
    const pins = await pinnedOrder(page);
    expect(pins.length).toBe(3);
    const pinCells = (await cells(page)).filter((c) => c.pinned);
    expect(new Set(pinCells.map((c) => Math.round(c.x))).size, "three pins fill one column top to bottom").toBe(1);
    await page.screenshot({ path: shot("grid-3-rows-1920x1080.png") });

    await page.reload();
    await expect(page.locator(".app")).toHaveAttribute("data-rows", "3");
    await expect(page.locator(`${LANE} ${TILE}`).first()).toBeVisible();
    await page.waitForTimeout(1500);
    await expectGrid(page, 3, colWidth, "three rows after a reload");

    await page.keyboard.press("v");
    colWidth = await measured();
    await expectGrid(page, 1, colWidth, "back to standard");
    const master = (await page.locator(MASTER).boundingBox()) as { height: number };
    for (const c of await cells(page)) expect(Math.abs(c.h - master.height), "standard mode: full height columns").toBeLessThanOrEqual(0.5);
    await page.getByTestId("view-toggle").click();
    await expect(page.locator(".app")).toHaveAttribute("data-rows", "2");
    expect(await page.evaluate(() => localStorage.getItem("cockpit.viewRows"))).toBe("2");
    expect(errors).toEqual([]);
    await context.close();
  });

  test("the master takes the left half while no agent runs and glides to its normal width when one starts", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    const sessions = await generateOnce("single", dataDir);
    const session = sessions[0]!;
    await page.goto(server!.origin);
    const master = page.locator(MASTER);
    await expect(master).toBeVisible();
    await expect(master).toHaveAttribute("data-wide", "true");
    await page.waitForTimeout(2500);
    const main = (await page.locator("main.main").boundingBox()) as { x: number; width: number };
    const wide = (await master.boundingBox()) as { x: number; width: number };
    expect(Math.abs(wide.width - (main.width - 12 - 6) / 2), "half of the usable width").toBeLessThanOrEqual(1);
    expect(Math.abs(wide.x - (main.x + 6))).toBeLessThanOrEqual(1);
    await page.screenshot({ path: shot("master-wide-1920x1080.png") });

    await page.evaluate(() => {
      const w = window as unknown as { masterWidths: number[] };
      w.masterWidths = [];
      const started = performance.now();
      const frame = () => {
        const el = document.querySelector('[data-testid="master-tile"]');
        if (el) w.masterWidths.push(el.getBoundingClientRect().width);
        if (performance.now() - started < 6000) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    const agent = "afeedc0de0000000a";
    writeProbeLine({ target: dataDir, projectDir: session.projectDir, sessionId: session.sessionId, agentId: agent, text: "Agent startet" });
    const tile = page.locator(`${LANE} ${TILE}[data-agent-id="${agent}"]`);
    await expect(tile).toHaveCount(1, { timeout: 10_000 });
    await expect(master).toHaveAttribute("data-wide", "false");
    await page.waitForTimeout(600);
    const normal = (await master.boundingBox()) as { x: number; width: number };
    expect(normal.width, "normal width with one agent").toBeLessThan(wide.width * 0.6);
    const box = (await tile.boundingBox()) as { x: number; width: number };
    expect(Math.abs(box.x - (normal.x + normal.width + 6)), "the agent column starts right of the master").toBeLessThanOrEqual(1);
    const widths = await page.evaluate(() => (window as unknown as { masterWidths: number[] }).masterWidths);
    expect(widths.some((w) => w < wide.width - 20 && w > normal.width + 20), "the width change is animated").toBe(true);
    for (let i = 1; i < widths.length; i++) expect(widths[i] as number, "the master narrows monotonically, no flapping").toBeLessThanOrEqual((widths[i - 1] as number) + 0.5);

    await tile.locator(".ctl-min").click();
    await expect(page.locator('[data-testid="dock-tab"]')).toHaveCount(1);
    await page.waitForTimeout(2000);
    await expect(master, "a running but minimised agent keeps the master at its normal width").toHaveAttribute("data-wide", "false");
    expect(errors).toEqual([]);
    await context.close();
  });

  test("the rail shows its accent border from the first frame of the collapse", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await generateOnce("team", dataDir);
    await page.goto(server!.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    await expect(page.locator(`${LANE} ${TILE}`).first()).toBeVisible();
    await page.waitForTimeout(1800);
    const seen = await page.evaluate(async () => {
      const probe = document.createElement("span");
      probe.style.color = "var(--accent)";
      document.body.append(probe);
      const accent = getComputedStyle(probe).color;
      probe.remove();
      (document.querySelector('[data-testid="master-minimize"]') as HTMLElement).click();
      const samples: Array<{ at: number; color: string; width: string; clipped: boolean; opacity: string; right: number; tiles: number }> = [];
      const started = performance.now();
      while (performance.now() - started < 420) {
        await new Promise((r) => requestAnimationFrame(r));
        const rail = document.querySelector('[data-testid="master-tile"]') as HTMLElement;
        const btn = rail.querySelector(".rail-btn") as HTMLElement | null;
        if (!btn) continue;
        const style = getComputedStyle(btn);
        const chain = [rail, btn];
        samples.push({
          at: performance.now() - started,
          color: style.borderRightColor,
          width: style.borderRightWidth,
          clipped: chain.some((el) => getComputedStyle(el).clipPath !== "none"),
          opacity: String(Math.min(...chain.map((el) => Number(getComputedStyle(el).opacity)))),
          right: btn.getBoundingClientRect().right,
          tiles: [...document.querySelectorAll('[data-testid="agent-tile"]')].filter((el) => el.getAnimations().length > 0).length
        });
      }
      return { accent, samples };
    });
    expect(seen.samples.length).toBeGreaterThan(5);
    const early = seen.samples.filter((s) => s.at < 200);
    expect(early.length).toBeGreaterThan(2);
    expect(early.some((s) => s.tiles > 0), "the columns are still moving while we look").toBe(true);
    for (const s of seen.samples) {
      expect(s.color, `border colour at ${Math.round(s.at)} ms`).toBe(seen.accent);
      expect(s.width).toBe("2px");
      expect(s.clipped, "the rail is not clipped during the animation").toBe(false);
      expect(s.opacity).toBe("1");
      expect(s.right).toBeLessThanOrEqual(6 + 30 + 0.5);
    }
    await context.close();
  });

  for (const width of [1440, 2560]) {
    test(`columns that fit fill the lane up to the dock at ${width}: master rail and one agent, normal master, pins and the row grid`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      const page = await context.newPage();
      const sessions = await generateOnce("single", dataDir);
      const session = sessions[0]!;
      await page.goto(server!.origin);
      await expect(page.locator(MASTER)).toBeVisible();
      await page.evaluate(() => {
        localStorage.removeItem("cockpit.viewRows");
        localStorage.removeItem("cockpit.masterMin");
      });
      const ids = [`afeedfill${width}a`, `afeedfill${width}b`, `afeedfill${width}c`];
      for (const agentId of ids) writeProbeLine({ target: dataDir, projectDir: session.projectDir, sessionId: session.sessionId, agentId, text: `Agent ${agentId}` });
      await expect(page.locator(`${LANE} ${TILE}`)).toHaveCount(3, { timeout: 10_000 });
      await page.mouse.move(4, 4);
      const filled = async (label: string) => {
        await page.waitForTimeout(500);
        const dock = page.locator('[data-testid="agent-dock"]');
        const main = (await page.locator("main.main").boundingBox()) as { x: number; width: number };
        const edge = (await dock.count()) > 0 ? ((await dock.boundingBox()) as { x: number }).x - 6 : main.x + main.width - 6;
        const all = await cells(page);
        expect(all.length).toBeGreaterThan(0);
        const right = Math.max(...all.map((c) => c.x + c.w));
        expect(Math.abs(right - edge), `${width} ${label}: the last column ends one gap before the dock`).toBeLessThanOrEqual(2);
        const master = (await page.locator(MASTER).boundingBox()) as { x: number; width: number };
        const left = Math.min(...all.map((c) => c.x));
        expect(Math.abs(left - (master.x + master.width + 6)), `${width} ${label}: the first column starts one gap after the master`).toBeLessThanOrEqual(2);
        await expect(page.locator(".lane-nav"), `${width} ${label}: nothing to scroll`).toHaveCount(0);
      };
      if (width >= 2560) await filled("three columns, normal master");
      await page.locator(`${LANE} ${TILE} .ctl-min`).first().click();
      await expect(page.locator('[data-testid="dock-tab"]')).toHaveCount(1);
      await page.waitForTimeout(500);
      if (width >= 2560) await filled("two columns and the dock");
      await page.locator(`${LANE} ${TILE} .ctl-min`).first().click();
      await expect(page.locator('[data-testid="dock-tab"]')).toHaveCount(2);
      await filled("one column and the dock");
      await page.locator("body").click({ position: { x: 4, y: 4 } });
      await page.keyboard.press("1");
      await expect(page.locator(MASTER)).toHaveAttribute("data-minimized", "true");
      await filled("master rail, one column and the dock");
      const only = (await cells(page))[0] as Cell;
      const dockLeft = ((await page.locator('[data-testid="agent-dock"]').boundingBox()) as { x: number }).x;
      expect(Math.abs(only.x + only.w + 6 - dockLeft), `${width}: column right edge plus the gap is the dock's left edge`).toBeLessThanOrEqual(2);
      if (width === 2560) await page.screenshot({ path: shot("fill-rail-one-agent-2560x900.png") });
      await page.locator(`${LANE} ${TILE} .pin-btn`).first().click();
      await expect(page.locator(`${PINNED} ${TILE}`)).toHaveCount(1);
      await filled("master rail, one pinned column and the dock");
      await page.locator('[data-testid="dock-tab"]').first().click();
      await expect(page.locator('[data-testid="dock-tab"]')).toHaveCount(1);
      await filled("master rail, one pinned and one lane column");
      await page.locator("body").click({ position: { x: 4, y: 4 } });
      await page.keyboard.press("v");
      await page.waitForTimeout(300);
      await expect(page.locator(".app"), "everything fits: the row grid is not available").toHaveAttribute("data-rows", "1");
      await expect(page.getByTestId("view-toggle")).toHaveAttribute("aria-disabled", "true");
      await page.keyboard.press("1");
      await expect(page.locator(MASTER)).toHaveAttribute("data-minimized", "false");
      await filled("normal master, one pinned and one lane column");
      await page.evaluate(() => {
        localStorage.removeItem("cockpit.viewRows");
        localStorage.removeItem("cockpit.masterMin");
      });
      await context.close();
    });
  }

  test("the row grid is only offered while columns would scroll: disabled with few agents, steps 3 to 2 to standard as room grows, restores the preference", async ({ browser }) => {
    test.setTimeout(180_000);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    const sessions = await generateOnce("single", dataDir);
    const session = sessions[0]!;
    await page.goto(server!.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    const app = page.locator(".app");
    const toggle = page.getByTestId("view-toggle");
    const add = (n: number) => writeProbeLine({ target: dataDir, projectDir: session.projectDir, sessionId: session.sessionId, agentId: `afeedrows0${n}`, text: `Agent ${n} arbeitet` });
    const noGap = async (label: string) => {
      await page.waitForTimeout(500);
      const main = (await page.locator("main.main").boundingBox()) as { x: number; width: number };
      const lane = (await page.locator(LANE).boundingBox()) as { x: number; width: number };
      const all = (await cells(page)).filter((c) => c.x < lane.x + lane.width - 1);
      const right = Math.max(...all.map((c) => c.x + c.w));
      expect(right, `${label}: no empty strip at the right`).toBeGreaterThanOrEqual(main.x + main.width - 6 - 2);
      const master = (await page.locator(MASTER).boundingBox()) as { x: number; width: number };
      expect(Math.abs(Math.min(...all.map((c) => c.x)) - (master.x + master.width + 6)), `${label}: no gap after the master`).toBeLessThanOrEqual(2);
    };

    add(1);
    add(2);
    await expect(page.locator(`${LANE} ${TILE}`)).toHaveCount(2, { timeout: 10_000 });
    await page.mouse.move(4, 4);
    await expect(app).toHaveAttribute("data-rows-max", "1");
    await expect(toggle).toHaveAttribute("aria-disabled", "true");
    await expect(toggle).toHaveClass(/key-disabled/);
    await expect(toggle).toHaveAttribute("title", "Erst bei mehr Agents");
    await page.keyboard.press("v");
    await toggle.click({ force: true });
    await page.waitForTimeout(400);
    await expect(app, "v does nothing while everything fits").toHaveAttribute("data-rows", "1");
    expect(await page.evaluate(() => localStorage.getItem("cockpit.viewRows"))).toBeNull();
    await noGap("two agents, standard");

    for (let n = 3; n <= 7; n++) add(n);
    await expect(page.locator(LANE)).toHaveAttribute("data-count", "7", { timeout: 10_000 });
    await expect(app).toHaveAttribute("data-rows-max", "3");
    await expect(toggle).toHaveAttribute("aria-disabled", "false");
    await expect(app, "more agents alone do not change the view").toHaveAttribute("data-rows", "1");
    await page.locator("body").click({ position: { x: 4, y: 4 } });
    await page.keyboard.press("v");
    await expect(app).toHaveAttribute("data-rows", "2");
    await page.keyboard.press("v");
    await expect(app).toHaveAttribute("data-rows", "3");
    expect(await page.evaluate(() => localStorage.getItem("cockpit.viewRows"))).toBe("3");
    await noGap("seven agents, three rows at 1440");
    await page.screenshot({ path: shot("rows-3-seven-agents-1440x900.png") });

    await page.setViewportSize({ width: 2560, height: 900 });
    await expect(app).toHaveAttribute("data-rows-max", "2");
    await expect(app, "the step down waits for a short hold").toHaveAttribute("data-rows", "3");
    await noGap("held three rows at 2560");
    await expect(app).toHaveAttribute("data-rows", "2", { timeout: 8000 });
    await expect(app).toHaveAttribute("data-rows-preferred", "3");
    await noGap("two rows at 2560");
    await expect(page.locator(".lane-nav")).toHaveCount(0);

    await page.setViewportSize({ width: 3840, height: 900 });
    await expect(app).toHaveAttribute("data-rows-max", "1");
    await expect(app).toHaveAttribute("data-rows", "1", { timeout: 8000 });
    await expect(toggle).toHaveAttribute("aria-disabled", "true");
    await noGap("standard at 3840");
    const master = (await page.locator(MASTER).boundingBox()) as { height: number };
    for (const c of await cells(page)) expect(Math.abs(c.h - master.height), "standard: full height columns").toBeLessThanOrEqual(0.5);

    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(app, "the preferred view comes back at once").toHaveAttribute("data-rows", "3", { timeout: 1500 });
    await noGap("three rows restored at 1440");

    await page.setViewportSize({ width: 2560, height: 900 });
    await page.waitForTimeout(1200);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(4500);
    await expect(app, "a short dip below the boundary does not flap the view").toHaveAttribute("data-rows", "3");

    await page.setViewportSize({ width: 2560, height: 900 });
    await expect(app).toHaveAttribute("data-rows", "2", { timeout: 8000 });
    await page.keyboard.press("v");
    await expect(app, "v cycles only through the levels that are useful now").toHaveAttribute("data-rows", "1");
    await expect(app).toHaveAttribute("data-rows-preferred", "1");
    await page.keyboard.press("v");
    await expect(app).toHaveAttribute("data-rows", "2");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(600);
    await expect(app, "the preference is what the user picked last").toHaveAttribute("data-rows", "2");
    expect(errors).toEqual([]);
    await context.close();
  });
});
