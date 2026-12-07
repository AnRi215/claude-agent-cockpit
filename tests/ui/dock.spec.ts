import { expect, test } from "@playwright/test";
import { MASTER, generateOnce, makeDataDir, removeDir, shot, startServer, trackPageErrors, type TestServer } from "./helpers";

const DOCK = '[data-testid="agent-dock"]';
const TAB = '[data-testid="task-tab"]';
const MORE = '[data-testid="dock-more"]';
const TOTAL = 12;

test.describe("dock overflow", () => {
  let dataDir = "";
  let server: TestServer | undefined;

  test.beforeEach(async () => {
    dataDir = makeDataDir("dock-overflow");
    server = await startServer(dataDir);
  });

  test.afterEach(async () => {
    await server?.stop();
    removeDir(dataDir);
  });

  for (const [width, height, fits] of [
    [1920, 1080, 4],
    [1440, 900, 3]
  ] as const) {
    test(`many tasks at ${width}x${height}: only what fits, +N stack, expand and collapse, no clipped labels`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width, height } });
      const page = await context.newPage();
      const errors = trackPageErrors(page);
      await generateOnce("tasks", dataDir);
      await page.goto(server!.origin);
      await expect(page.locator(MASTER)).toBeVisible();
      const tabs = page.locator(`${DOCK} ${TAB}`);
      const more = page.locator(MORE);
      await expect(more).toBeVisible();
      await page.waitForTimeout(300);

      const clipped = () =>
        page.locator(DOCK).evaluate((dock) => {
          const bad: string[] = [];
          const area = dock.getBoundingClientRect();
          for (const tab of dock.querySelectorAll<HTMLElement>('[data-testid="task-tab"], [data-testid="dock-tab"]')) {
            const box = tab.getBoundingClientRect();
            for (const el of tab.querySelectorAll<HTMLElement>(".dock-glyph, .chip, .dock-time")) {
              const r = el.getBoundingClientRect();
              if (el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight) bad.push(`overflow ${el.className}: ${el.textContent}`);
              if (r.top < box.top - 0.5 || r.bottom > box.bottom + 0.5 || r.height < 8) bad.push(`outside ${el.className}: ${el.textContent}`);
            }
            const time = tab.querySelector(".dock-time");
            if (time && !/^\d{1,2}[smhd]$/.test((time.textContent ?? "").trim())) bad.push(`time ${time.textContent}`);
            const title = tab.querySelector<HTMLElement>(".dock-title");
            if (title && title.getBoundingClientRect().height < 24) bad.push(`title too short: ${title.textContent}`);
            if (box.left < area.left - 0.5 || box.right > area.right + 0.5) bad.push("tab leaves the dock column");
          }
          return bad;
        });

      const visible = await tabs.count();
      expect(visible, "entries in the short list").toBe(fits);
      const steady = async (target: ReturnType<typeof tabs.nth>) => {
        const sampling = page.locator(DOCK).evaluate(
          (dock) =>
            new Promise<string[]>((resolve) => {
              const frames: string[] = [];
              const started = performance.now();
              const step = () => {
                const scroller = dock.querySelector(".dock-scroll") as HTMLElement;
                const rects = [...dock.querySelectorAll<HTMLElement>('[data-testid="task-tab"], [data-testid="dock-more"]')].map((e) => {
                  const r = e.getBoundingClientRect();
                  return `${Math.round(r.top)}:${Math.round(r.height)}`;
                });
                frames.push(`${rects.join(" ")} | ${scroller.scrollHeight} ${scroller.scrollTop}`);
                if (performance.now() - started < 450) requestAnimationFrame(step);
                else resolve(frames);
              };
              step();
            })
        );
        await target.click();
        const frames = await sampling;
        expect(frames.length).toBeGreaterThan(8);
        expect([...new Set(frames)], "no tab moves or resizes while the detail animates").toHaveLength(1);
      };
      const inViewport = async (id: string) => {
        const box = (await page.locator(`${DOCK} [data-testid="task-detail"][data-agent-id="${id}"]`).boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height).toBeLessThanOrEqual(height);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        expect(box.height).toBeGreaterThan(150);
      };
      await expect(page.locator('[data-testid="dock-more-count"]')).toHaveText(`+${TOTAL - visible}`);
      await expect(more).toHaveAttribute("aria-expanded", "false");
      await expect(more).toHaveAccessibleName(new RegExp(`${TOTAL - visible} weitere`));
      expect(await clipped()).toEqual([]);

      const dock = (await page.locator(DOCK).boundingBox())!;
      const moreBox = (await more.boundingBox())!;
      const boxes = await tabs.evaluateAll((els) => els.map((e) => ({ top: e.getBoundingClientRect().top, bottom: e.getBoundingClientRect().bottom })));
      for (const b of boxes) {
        expect(b.bottom - b.top, "every tab has room for its label").toBeGreaterThanOrEqual(200);
        expect(b.bottom, "tabs end above the more entry").toBeLessThanOrEqual(moreBox.y - 8);
      }
      for (let i = 1; i < boxes.length; i += 1) expect(boxes[i]!.top).toBeGreaterThanOrEqual(boxes[i - 1]!.bottom);
      expect(moreBox.y + moreBox.height).toBeLessThanOrEqual(dock.y + dock.height + 0.5);
      expect(moreBox.y - boxes[boxes.length - 1]!.bottom, "the stack sits right under the last entry").toBeLessThanOrEqual(30);
      const shownIds = await tabs.evaluateAll((els) => els.map((e) => e.getAttribute("data-agent-id")));
      await page.screenshot({ path: shot(`dock-overflow-${width}x${height}.png`) });

      await page.waitForTimeout(3200);
      expect(await tabs.evaluateAll((els) => els.map((e) => e.getAttribute("data-agent-id"))), "the shown entries do not jump").toEqual(shownIds);

      const bottom = tabs.nth(visible - 1);
      const bottomId = (await bottom.getAttribute("data-agent-id")) ?? "";
      await steady(bottom);
      await expect(bottom).toHaveAttribute("aria-expanded", "true");
      await inViewport(bottomId);
      const bottomTab = (await bottom.boundingBox())!;
      const bottomDetail = (await page.locator(`${DOCK} [data-testid="task-detail"][data-agent-id="${bottomId}"]`).boundingBox())!;
      expect(Math.abs(bottomDetail.y - bottomTab.y)).toBeLessThanOrEqual(1);
      expect(Math.abs(bottomDetail.height - bottomTab.height), "the detail uses exactly its row").toBeLessThanOrEqual(1);
      expect(bottomDetail.y + bottomDetail.height, "the detail ends above the more entry").toBeLessThanOrEqual(moreBox.y);
      await page.screenshot({ path: shot(`dock-bottom-detail-${width}x${height}.png`) });
      await steady(bottom);
      await expect(bottom).toHaveAttribute("aria-expanded", "false");

      const insideColumn = async (act: () => Promise<void>) => {
        const sampling = page.locator(DOCK).evaluate(
          (dock) =>
            new Promise<{ frames: number; bad: string[] }>((resolve) => {
              const bad = new Set<string>();
              let frames = 0;
              const started = performance.now();
              const step = () => {
                frames += 1;
                const area = dock.getBoundingClientRect();
                const tiles = [...document.querySelectorAll<HTMLElement>('[data-testid="agent-tile"], [data-testid="master-tile"]')].map((e) => e.getBoundingClientRect());
                const nearest = Math.max(...tiles.map((r) => r.right));
                for (const el of dock.querySelectorAll<HTMLElement>('.dock-more, .dock-more-layer, .dock-more-body, [data-testid="task-tab"], [data-testid="dock-tab"], [data-testid="task-item"]')) {
                  const r = el.getBoundingClientRect();
                  const name = el.className || el.tagName;
                  if (r.left < area.left - 0.5 || r.right > area.right + 0.5) bad.add(`${name} leaves the dock column: ${Math.round(r.left)}..${Math.round(r.right)} vs ${Math.round(area.left)}..${Math.round(area.right)}`);
                  if (r.left < nearest - 0.5) bad.add(`${name} overlaps the agent column`);
                  if (r.top < area.top - 0.5 || r.bottom > area.bottom + 0.5) {
                    if (!el.closest(".dock-scroll")) bad.add(`${name} leaves the dock vertically`);
                  }
                }
                if (performance.now() - started < 420) requestAnimationFrame(step);
                else resolve({ frames, bad: [...bad] });
              };
              step();
            })
        );
        await act();
        const result = await sampling;
        expect(result.frames).toBeGreaterThan(8);
        expect(result.bad).toEqual([]);
      };
      const stackShape = () =>
        more.evaluate((el) => {
          const front = (el.querySelector(".dock-more-body") as HTMLElement).getBoundingClientRect();
          return [...el.querySelectorAll<HTMLElement>(".dock-more-layer")].map((l) => {
            const r = l.getBoundingClientRect();
            return { dx: Math.round((r.left - front.left) * 10) / 10, dw: Math.round((r.width - front.width) * 10) / 10, up: Math.round(front.top - r.top) };
          });
        });
      await page.mouse.move(4, 4);
      await page.waitForTimeout(300);
      await insideColumn(async () => {});
      const resting = await stackShape();
      expect(resting).toHaveLength(2);
      for (const layer of resting) {
        expect(layer.dx, "resting layers share the front card's x").toBe(0);
        expect(layer.dw, "resting layers share the front card's width").toBe(0);
        expect(layer.up, "resting layers are offset upward only").toBeGreaterThan(0);
      }
      await page.screenshot({ path: shot(`dock-stack-rest-${width}x${height}.png`) });
      await insideColumn(() => more.hover());
      for (const layer of await stackShape()) {
        expect(layer.dx).toBe(0);
        expect(layer.dw).toBe(0);
      }
      const lifted = await more.evaluate((el) => [...el.querySelectorAll<HTMLElement>(".dock-more-layer")].map((l) => Math.round(el.getBoundingClientRect().top - l.getBoundingClientRect().top)));
      expect(Math.min(...lifted), "the stack fans straight up on hover").toBeGreaterThanOrEqual(8);
      await page.screenshot({ path: shot(`dock-stack-hover-${width}x${height}.png`) });
      await insideColumn(() => more.click());
      await expect(tabs).toHaveCount(TOTAL);
      await expect(more).toHaveAttribute("aria-expanded", "true");
      await page.waitForTimeout(450);
      expect(await clipped()).toEqual([]);
      expect(await tabs.evaluateAll((els, n) => els.slice(0, n).map((e) => e.getAttribute("data-agent-id")), visible), "the first entries stay where they were").toEqual(shownIds);
      const scroll = await page.locator(`${DOCK} .dock-scroll`).evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }));
      expect(scroll.scroll, "the expanded list scrolls inside the dock").toBeGreaterThan(scroll.client);
      expect((await page.locator(DOCK).boundingBox())!, "the dock keeps its box").toEqual(dock);

      const last = tabs.nth(TOTAL - 1);
      const lastId = (await last.getAttribute("data-agent-id")) ?? "";
      await page.locator(`${DOCK} .dock-scroll`).evaluate((el) => el.scrollTo({ top: el.scrollHeight, behavior: "instant" }));
      await steady(last);
      const detail = page.locator(`${DOCK} [data-testid="task-detail"][data-agent-id="${lastId}"]`);
      await expect(detail).toBeVisible();
      await inViewport(lastId);
      const tabBox = (await last.boundingBox())!;
      const detailBox = (await detail.boundingBox())!;
      expect(Math.abs(detailBox.y - tabBox.y), "the detail opens at its own row in the expanded list").toBeLessThanOrEqual(1);
      await page.screenshot({ path: shot(`dock-expanded-${width}x${height}.png`) });

      await more.click();
      await expect(more).toHaveAttribute("aria-expanded", "false");
      await expect(tabs).toHaveCount(visible);
      await expect(page.locator(`${DOCK} ${TAB}[data-agent-id="${lastId}"]`), "a task with an open detail stays in the short list").toBeVisible();
      await expect(detail).toBeVisible();
      await expect(page.locator('[data-testid="dock-more-count"]')).toHaveText(`+${TOTAL - visible}`);

      await page.locator(`${DOCK} ${TAB}[data-agent-id="${lastId}"]`).focus();
      await page.keyboard.press("Escape");
      await expect(detail).toHaveCount(0);

      await more.focus();
      await page.keyboard.press("Enter");
      await expect(tabs).toHaveCount(TOTAL);
      await tabs.nth(0).focus();
      await page.keyboard.press("Escape");
      await expect(tabs).toHaveCount(visible);
      await expect(more).toBeFocused();
      await expect(more).toHaveAttribute("aria-expanded", "false");

      await page.evaluate(() => document.documentElement.classList.add("no-anim"));
      await more.click();
      await expect(tabs).toHaveCount(TOTAL);
      await more.click();
      expect(await tabs.count(), "without animations the list collapses at once").toBe(visible);
      expect(errors).toEqual([]);
      await context.close();
    });
  }
});
