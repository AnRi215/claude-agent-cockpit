import { expect, test, type Page } from "@playwright/test";
import { MASTER, TILE, generateOnce, makeDataDir, removeDir, shot, startServer, startStreaming, trackPageErrors, waitForFile, type StreamingRun, type TestServer } from "./helpers";

const CANVAS = '[data-testid="pet-canvas"]';
const TOGGLE = '[data-testid="pet-toggle"]';
const LANE = '[data-testid="agent-lane"]';

interface PerchSample {
  ref: string;
  ledgeX: number;
  ledgeY: number;
  left: number;
  top: number;
  groupX: number | null;
  groupY: number | null;
  scroll: number;
}

function samplePerches(page: Page, ms: number): Promise<PerchSample[]> {
  return page.evaluate(
    async ({ ms, canvasSel, laneSel }) => {
      const canvas = document.querySelector<HTMLElement>(canvasSel);
      const lane = document.querySelector<HTMLElement>(laneSel);
      const out: PerchSample[] = [];
      const end = performance.now() + ms;
      while (performance.now() < end) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
        for (const entry of (canvas?.dataset.perch ?? "").split(";")) {
          const [ref, relX, relY, x, y] = entry.split(",");
          if (!ref || !ref.startsWith("tile:")) continue;
          const el = document.querySelector<HTMLElement>(`[data-testid="agent-tile"][data-agent-id="${ref.slice(5)}"]`);
          if (!el) continue;
          const r = el.getBoundingClientRect();
          const name = getComputedStyle(el).getPropertyValue("view-transition-name").trim();
          const m = name && name !== "none" ? /^matrix\(([^)]+)\)$/.exec(getComputedStyle(document.documentElement, `::view-transition-group(${name})`).transform) : null;
          const parts = m ? (m[1] ?? "").split(",").map(Number) : [];
          out.push({
            ref,
            ledgeX: Number(x) - Number(relX),
            ledgeY: Number(y) - Number(relY),
            left: r.left,
            top: r.top,
            groupX: parts[4] ?? null,
            groupY: parts[5] ?? null,
            scroll: lane?.scrollLeft ?? 0
          });
        }
      }
      return out;
    },
    { ms, canvasSel: CANVAS, laneSel: LANE }
  );
}

function paintedPixels(page: Page): Promise<number> {
  return page.evaluate((selector) => {
    const canvas = document.querySelector<HTMLCanvasElement>(selector);
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return 0;
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let n = 0;
    for (let i = 3; i < data.length; i += 4) if ((data[i] ?? 0) > 0) n += 1;
    return n;
  }, CANVAS);
}

test.describe("pets", () => {
  let dataDir = "";
  let server: TestServer | undefined;
  let run: StreamingRun | undefined;

  test.afterEach(async () => {
    await run?.stop();
    await server?.stop();
    removeDir(dataDir);
  });

  test("pets stay on their tile while the lane glides and while a pin transition runs", async ({ browser }) => {
    dataDir = makeDataDir("pets-ride");
    server = await startServer(dataDir);
    await generateOnce("workflow16", dataDir);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    await page.goto(server.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    await expect(page.locator(`${LANE} ${TILE}`).first()).toBeVisible();
    const canvas = page.locator(CANVAS);
    const lane = page.locator(LANE);
    await page.mouse.move(4, 4);
    const perched = async () => ((await canvas.getAttribute("data-perch")) ?? "").split(";").filter((e) => e.startsWith("tile:")).length;
    await expect.poll(perched, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);

    let gliding: PerchSample[] = [];
    for (let attempt = 0; attempt < 6 && gliding.length < 8; attempt += 1) {
      await expect.poll(perched, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
      await lane.focus();
      const sampling = samplePerches(page, 900);
      await page.keyboard.press(attempt % 2 === 0 ? "ArrowRight" : "ArrowLeft");
      const samples = await sampling;
      let last = samples[0]?.scroll ?? 0;
      for (const sample of samples) {
        if (Math.abs(sample.scroll - last) > 0.5) gliding.push(sample);
        last = sample.scroll;
      }
    }
    expect(gliding.length, "pets were on tiles while the lane moved").toBeGreaterThanOrEqual(8);
    expect(new Set(gliding.map((g) => Math.round(g.scroll))).size, "the glide was sampled at several positions").toBeGreaterThan(3);
    for (const g of gliding) {
      expect(Math.abs(g.ledgeX - g.left), `pet ledge follows ${g.ref} horizontally at scroll ${g.scroll}`).toBeLessThanOrEqual(2);
      expect(Math.abs(g.ledgeY - g.top), `pet ledge follows ${g.ref} vertically`).toBeLessThanOrEqual(2);
    }

    const moving: PerchSample[] = [];
    for (let attempt = 0; attempt < 8 && moving.length < 6; attempt += 1) {
      await expect.poll(perched, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
      const ref = ((await canvas.getAttribute("data-perch")) ?? "").split(";").find((e) => e.startsWith("tile:"))?.split(",")[0] ?? "";
      const pin = page.locator(`${TILE}[data-agent-id="${ref.slice(5)}"] .pin-btn`);
      if ((await pin.count()) !== 1) continue;
      const sampling = samplePerches(page, 700);
      await pin.click();
      const samples = await sampling;
      const seen = new Map<string, PerchSample>();
      for (const sample of samples) {
        const prev = seen.get(sample.ref);
        if (prev && (Math.abs(prev.left - sample.left) > 0.5 || Math.abs(prev.top - sample.top) > 0.5 || sample.groupX !== null)) moving.push(sample);
        seen.set(sample.ref, sample);
      }
      await page.mouse.move(4, 4);
      await page.waitForTimeout(400);
    }
    expect(moving.length, "pets were on tiles that moved for a pin or unpin").toBeGreaterThanOrEqual(6);
    for (const g of moving) {
      expect(Math.abs(g.ledgeX - (g.groupX ?? g.left)), `pet ledge follows the moving ${g.ref} horizontally`).toBeLessThanOrEqual(2);
      expect(Math.abs(g.ledgeY - (g.groupY ?? g.top)), `pet ledge follows the moving ${g.ref} vertically`).toBeLessThanOrEqual(2);
    }

    const fallen = async () => Number((await canvas.getAttribute("data-falls")) ?? 0);
    let dropped = false;
    for (let attempt = 0; attempt < 4 && !dropped; attempt += 1) {
      const settled = async () => ((await canvas.getAttribute("data-perch")) ?? "").split(";").find((e) => e.startsWith("tile:") && e.endsWith(",1"))?.split(",")[0] ?? "";
      await expect.poll(settled, { timeout: 30_000 }).not.toBe("");
      const ref = await settled();
      const minimise = page.locator(`${TILE}[data-agent-id="${ref.slice(5)}"] .ctl-min`);
      if ((await minimise.count()) !== 1) continue;
      const before = await fallen();
      const shown = Number(await canvas.getAttribute("data-visible"));
      await minimise.click();
      await page.waitForTimeout(250);
      dropped = (await fallen()) > before;
      if (dropped) expect(Number(await canvas.getAttribute("data-visible")), "the pet drops instead of vanishing").toBeGreaterThanOrEqual(shown);
      await page.mouse.move(4, 4);
    }
    expect(dropped, "a pet whose tile was minimised fell off instead of vanishing").toBe(true);
    expect(errors).toEqual([]);
    await context.close();
  });

  test("a finished agent's pet leaves within seconds, pets exist only for active tiles plus the master", async ({ browser }) => {
    dataDir = makeDataDir("pets-finish");
    server = await startServer(dataDir);
    run = startStreaming("workflow16", dataDir, 4);
    await waitForFile(dataDir);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    await page.goto(server.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    const canvas = page.locator(CANVAS);
    await expect.poll(async () => ((await canvas.getAttribute("data-ids")) ?? "").length, { timeout: 60_000 }).toBeGreaterThan(0);
    const result = await page.evaluate(
      async ({ canvasSel, tileSel, laneSel }) => {
        const canvas = document.querySelector<HTMLElement>(canvasSel);
        const active = new Set(["queued", "running", "waiting", "unknown"]);
        const since = new Map<string, number>();
        let longest = 0;
        let finished = 0;
        let samples = 0;
        const wasActive = new Set<string>();
        const end = performance.now() + 30_000;
        while (performance.now() < end) {
          await new Promise((resolve) => setTimeout(resolve, 200));
          samples += 1;
          const ok = new Set<string>();
          for (const el of document.querySelectorAll<HTMLElement>(tileSel)) if (active.has(el.dataset.status ?? "")) ok.add(el.dataset.agentId ?? "");
          const ids = (canvas?.dataset.ids ?? "").split(",").filter(Boolean);
          const now = performance.now();
          for (const id of ids) {
            if (ok.has(id)) {
              wasActive.add(id);
              since.delete(id);
              continue;
            }
            if (!since.has(id)) {
              since.set(id, now);
              if (wasActive.has(id)) finished += 1;
            }
            longest = Math.max(longest, now - (since.get(id) ?? now));
          }
          for (const id of [...since.keys()]) if (!ids.includes(id)) since.delete(id);
        }
        const lane = document.querySelector<HTMLElement>(laneSel)?.getBoundingClientRect();
        const shown: string[] = [];
        for (const el of document.querySelectorAll<HTMLElement>(tileSel)) {
          const r = el.getBoundingClientRect();
          const inLane = el.closest(laneSel) !== null;
          if (active.has(el.dataset.status ?? "") && (!inLane || !lane || (r.right > lane.left + 1 && r.left < lane.right - 1))) shown.push(el.dataset.agentId ?? "");
        }
        return { longest, finished, samples, shown, ids: (canvas?.dataset.ids ?? "").split(",").filter(Boolean), pets: Number(canvas?.dataset.pets ?? 0), master: canvas?.dataset.master, lingering: [...since.keys()] };
      },
      { canvasSel: CANVAS, tileSel: TILE, laneSel: LANE }
    );
    expect(result.samples).toBeGreaterThan(50);
    expect(result.finished, "at least one agent with a pet finished while watching").toBeGreaterThanOrEqual(1);
    expect(result.longest, "a pet without an active tile is gone within 6 s").toBeLessThanOrEqual(6000);
    await expect
      .poll(
        async () => {
          const state = await page.evaluate(
            ({ canvasSel, tileSel }) => {
              const active = new Set(["queued", "running", "waiting", "unknown"]);
              const canvas = document.querySelector<HTMLElement>(canvasSel);
              const ids = (canvas?.dataset.ids ?? "").split(",").filter(Boolean);
              const tiles = new Set<string>();
              for (const el of document.querySelectorAll<HTMLElement>(tileSel)) if (active.has(el.dataset.status ?? "")) tiles.add(el.dataset.agentId ?? "");
              return { stray: ids.filter((id) => !tiles.has(id)).length, pets: Number(canvas?.dataset.pets ?? 0), ids: ids.length, master: canvas?.dataset.master === "1" ? 1 : 0 };
            },
            { canvasSel: CANVAS, tileSel: TILE }
          );
          return state.stray === 0 && state.pets === state.ids + state.master;
        },
        { timeout: 8000 }
      )
      .toBe(true);
    const cardPets = ((await canvas.getAttribute("data-perch")) ?? "").split(";").filter((e) => e.startsWith("card:"));
    const ids = new Set(((await canvas.getAttribute("data-ids")) ?? "").split(",").filter(Boolean));
    for (const entry of cardPets) expect(ids.has(entry.split(",")[0]?.slice(5) ?? ""), "no pet sits on its own finished card").toBe(false);
    expect(errors).toEqual([]);
    await context.close();
  });

  test("pet canvas is on by default, p toggles it, the choice survives a reload, no console errors", async ({ browser }) => {
    dataDir = makeDataDir("pets");
    server = await startServer(dataDir);
    run = startStreaming("team", dataDir, 1);
    await waitForFile(dataDir);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    await page.goto(server.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    await expect(page.locator(TILE).first()).toBeVisible({ timeout: 30_000 });

    const canvas = page.locator(CANVAS);
    await expect(canvas).toHaveCount(1);
    await expect(page.locator(TOGGLE), "no pets button in the header, the p key toggles").toHaveCount(0);
    expect(await canvas.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");
    expect(await canvas.evaluate((el) => getComputedStyle(el).position)).toBe("fixed");
    expect(await page.evaluate(() => localStorage.getItem("cockpit.pets"))).not.toBe("0");

    await expect.poll(async () => Number(await canvas.getAttribute("data-pets")), { timeout: 20_000 }).toBeGreaterThan(0);
    expect(Number(await canvas.getAttribute("data-pets"))).toBeLessThanOrEqual(12);
    await expect(canvas).toHaveAttribute("data-mode", "anim");
    await expect(canvas).toHaveAttribute("data-master", "1");
    await expect.poll(async () => Number(await canvas.getAttribute("data-visible")), { timeout: 20_000 }).toBeGreaterThan(0);
    await expect.poll(() => paintedPixels(page), { timeout: 20_000 }).toBeGreaterThan(100);
    await page.locator(TILE).first().locator(".pin-btn").click();
    await expect(page.locator('[data-testid="pinned-group"]')).toBeVisible();
    await page.locator(TILE).first().locator(".pin-btn").click();
    await expect.poll(() => page.locator(TILE).count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(4);
    await expect.poll(async () => Number(await canvas.getAttribute("data-visible")), { timeout: 30_000 }).toBeGreaterThanOrEqual(3);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: shot("pets-1440x900.png") });

    const html = page.locator("html");
    let held = false;
    for (let attempt = 0; attempt < 8 && !held; attempt += 1) {
      await expect.poll(async () => (await canvas.getAttribute("data-spots")) ?? "", { timeout: 20_000 }).not.toBe("");
      const [sx, sy] = ((await canvas.getAttribute("data-spots")) ?? "").split(";")[0]?.split(",").map(Number) ?? [];
      if (sx === undefined || sy === undefined) continue;
      await page.mouse.move(sx, sy);
      await page.mouse.move(sx + 1, sy);
      await page.mouse.down();
      held = (await canvas.getAttribute("data-grab")) === "held";
      if (!held) await page.mouse.up();
      else {
        await expect(html).toHaveClass(/pet-grabbing/);
        await page.mouse.move(sx + 60, sy + 120, { steps: 4 });
        expect(await paintedPixels(page)).toBeGreaterThan(100);
        await page.mouse.move(sx + 240, sy + 260, { steps: 5 });
        await page.mouse.up();
      }
    }
    expect(held, "a pet could be grabbed").toBe(true);
    await expect(html).not.toHaveClass(/pet-grabbing/);
    await expect(canvas).toHaveAttribute("data-grab", /^(flying|caught:)/);
    await expect(canvas).toHaveAttribute("data-grab", /^caught:/, { timeout: 2500 });
    await page.locator(TILE).first().locator(".pin-btn").click();
    await expect(page.locator('[data-testid="pinned-group"]')).toBeVisible();
    await page.locator(TILE).first().locator(".pin-btn").click();
    await expect(page.locator('[data-testid="pinned-group"]')).toHaveCount(0);

    await page.locator('select[name="session"]').focus();
    await page.keyboard.press("p");
    await expect(canvas).toHaveCount(1);
    await page.locator("body").click({ position: { x: 5, y: 400 } });

    await page.keyboard.press("m");
    await expect(canvas).toHaveAttribute("data-mode", "still", { timeout: 5000 });
    await expect.poll(() => paintedPixels(page), { timeout: 10_000 }).toBeGreaterThan(100);
    await page.keyboard.press("m");
    await expect(canvas).toHaveAttribute("data-mode", "anim", { timeout: 5000 });

    await expect.poll(async () => Number(await canvas.getAttribute("data-visible")), { timeout: 20_000 }).toBeGreaterThan(0);
    await page.keyboard.press("p");
    expect(await page.evaluate(() => localStorage.getItem("cockpit.pets"))).toBe("0");
    expect(await canvas.count()).toBe(1);
    await expect(canvas).toHaveAttribute("data-leaving", "1");
    await page.keyboard.press("p");
    expect(await page.evaluate(() => localStorage.getItem("cockpit.pets"))).toBe("1");
    await expect(canvas).not.toHaveAttribute("data-leaving", "1");
    await page.waitForTimeout(1600);
    await expect(canvas).toHaveCount(1);
    await expect.poll(async () => Number(await canvas.getAttribute("data-visible")), { timeout: 20_000 }).toBeGreaterThan(0);
    await expect.poll(() => paintedPixels(page), { timeout: 10_000 }).toBeGreaterThan(100);

    await page.keyboard.press("p");
    expect(await canvas.count()).toBe(1);
    await page.waitForTimeout(1500);
    expect(await canvas.count()).toBe(0);
    expect(await page.evaluate(() => localStorage.getItem("cockpit.pets"))).toBe("0");

    await page.reload();
    await expect(page.locator(MASTER)).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("cockpit.pets"))).toBe("0");
    await expect(page.locator(CANVAS)).toHaveCount(0);

    await page.keyboard.press("p");
    await expect(page.locator(CANVAS)).toHaveCount(1);
    expect(await page.evaluate(() => localStorage.getItem("cockpit.pets"))).toBe("1");
    await page.reload();
    await expect(page.locator(MASTER)).toBeVisible();
    await expect(page.locator(CANVAS)).toHaveCount(1);

    await page.keyboard.press("p");
    await expect(page.locator(CANVAS)).toHaveCount(0);
    await page.keyboard.press("p");
    await expect(page.locator(CANVAS)).toHaveCount(1);
    expect(errors).toEqual([]);
    await context.close();
  });
});
