import { expect, test, type Page } from "@playwright/test";
import { MASTER, TILE, makeDataDir, removeDir, shot, startServer, startStreaming, trackPageErrors, waitForFile, type StreamingRun, type TestServer } from "./helpers";

const CANVAS = '[data-testid="pet-canvas"]';
const FEED = '[data-testid="feed-toggle"]';

interface Fed {
  id: string;
  eaten: number;
  phase: string;
  x: number;
  y: number;
}

async function fedList(page: Page): Promise<Fed[]> {
  const raw = (await page.locator(CANVAS).getAttribute("data-fed")) ?? "";
  return raw
    .split(";")
    .filter(Boolean)
    .map((entry) => {
      const [id = "", eaten = "0", phase = "", x = "0", y = "0"] = entry.split(",");
      return { id, eaten: Number(eaten), phase, x: Number(x), y: Number(y) };
    });
}

async function fedOne(page: Page, id: string): Promise<Fed | undefined> {
  return (await fedList(page)).find((f) => f.id === id);
}

async function bowl(page: Page): Promise<{ x: number; heapY: number; bodyY: number; state: string } | null> {
  const raw = (await page.locator(CANVAS).getAttribute("data-bowl")) ?? "";
  const [x, heapY, bodyY, state = ""] = raw.split(",");
  if (x === undefined || heapY === undefined || bodyY === undefined) return null;
  return { x: Number(x), heapY: Number(heapY), bodyY: Number(bodyY), state };
}

/* Pulls one token out of the bowl and drops it onto the Clawd `id`; resolves to its count afterwards. */
async function feedToken(page: Page, id: string, still = false): Promise<number> {
  const before = (await fedOne(page, id))?.eaten ?? -1;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    await expect.poll(async () => ["wait", "walk", "joy"].includes((await fedOne(page, id))?.phase ?? ""), { timeout: 30_000 }).toBe(true);
    const b = await bowl(page);
    const pet = await fedOne(page, id);
    if (!b || !pet) continue;
    await page.mouse.move(b.x, b.heapY);
    await page.mouse.down();
    await expect(page.locator(CANVAS)).toHaveAttribute("data-token", "held");
    const target = (await fedOne(page, id)) ?? pet;
    await page.mouse.move(target.x, target.y, { steps: 6 });
    await page.waitForTimeout(still ? 30 : 120);
    const now = (await fedOne(page, id)) ?? target;
    await page.mouse.move(now.x, now.y, { steps: 2 });
    await page.mouse.up();
    const ok = await expect
      .poll(async () => (await fedOne(page, id))?.eaten ?? -1, { timeout: 2500 })
      .toBe(before + 1)
      .then(
        () => true,
        () => false
      );
    if (ok) return before + 1;
  }
  return (await fedOne(page, id))?.eaten ?? -1;
}

test.describe("feeding the Clawds", () => {
  let dataDir = "";
  let server: TestServer | undefined;
  let run: StreamingRun | undefined;

  test.afterEach(async () => {
    await run?.stop();
    await server?.stop();
    removeDir(dataDir);
  });

  test("y opens the bowl, Clawds come over, five tokens fill one up and it goes home, y again brings it back, Esc closes", async ({ browser }) => {
    dataDir = makeDataDir("feed");
    server = await startServer(dataDir);
    run = startStreaming("workflow16", dataDir, 1);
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
    await expect.poll(async () => Number(await canvas.getAttribute("data-visible")), { timeout: 20_000 }).toBeGreaterThan(1);

    const button = page.locator(FEED);
    await expect(button).toHaveAttribute("data-key", "y");
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect(button).toHaveAttribute("aria-keyshortcuts", "y");
    await expect(button).toHaveText("füttern");
    await expect(button).toHaveAttribute("title", "Clawds füttern (Taste y)");
    await page.mouse.move(4, 4);

    await page.keyboard.press("y");
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(canvas).toHaveAttribute("data-feed", "open");
    await expect.poll(async () => (await bowl(page))?.state ?? "", { timeout: 5000 }).toBe("rest");
    await expect.poll(async () => (await fedList(page)).filter((f) => f.phase === "wait").length, { timeout: 40_000 }).toBeGreaterThanOrEqual(2);
    await page.screenshot({ path: shot("feed-open-1440x900.png") });

    const waiting = (await fedList(page)).filter((f) => f.phase === "wait");
    const b = await bowl(page);
    expect(b).not.toBeNull();
    const xs = waiting.map((f) => f.x).sort((p, q) => p - q);
    for (let i = 1; i < xs.length; i += 1) expect((xs[i] ?? 0) - (xs[i - 1] ?? 0), "Clawds at the bowl do not overlap").toBeGreaterThanOrEqual(30);
    for (const f of waiting) expect(Math.abs(f.x - (b?.x ?? 0)), "nobody stands in the bowl").toBeGreaterThanOrEqual(30);

    const miss = await fedList(page);
    await page.mouse.move(b?.x ?? 0, b?.heapY ?? 0);
    await page.mouse.down();
    await expect(canvas).toHaveAttribute("data-token", "held");
    await page.mouse.move((b?.x ?? 0) + 10, 600, { steps: 4 });
    await page.mouse.up();
    await expect(canvas).toHaveAttribute("data-token", "fly");
    await expect(canvas).toHaveAttribute("data-token", "", { timeout: 2000 });
    expect((await fedList(page)).reduce((n, f) => n + f.eaten, 0), "a token dropped on nothing goes back to the bowl").toBe(miss.reduce((n, f) => n + f.eaten, 0));

    const id = waiting[0]?.id ?? "";
    for (let n = 1; n <= 5; n += 1) expect(await feedToken(page, id), `token ${n}`).toBe(n);
    await expect.poll(async () => (await fedOne(page, id))?.phase, { timeout: 5000 }).toBe("full");
    await page.screenshot({ path: shot("feed-full-1440x900.png") });
    await expect.poll(async () => (await fedOne(page, id))?.phase, { timeout: 10_000 }).toMatch(/^(home|done)$/);
    const retired = async () => !((await canvas.getAttribute("data-ids")) ?? "").split(",").includes(id);
    await expect.poll(async () => ((await retired()) ? "retired" : (await fedOne(page, id))?.phase), { timeout: 30_000 }).toMatch(/^(done|retired)$/);
    const gone = await retired();

    await page.keyboard.press("y");
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect.poll(async () => (await canvas.getAttribute("data-feed")) ?? "gone", { timeout: 40_000 }).toBe("gone");

    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(canvas).toHaveAttribute("data-feed", "open");
    await expect
      .poll(
        async () => {
          const list = await fedList(page);
          const again = gone ? list.find((f) => ["notice", "walk", "wait"].includes(f.phase)) : list.find((f) => f.id === id);
          return again ? `${again.eaten}:${["notice", "walk", "wait"].includes(again.phase)}` : "";
        },
        { timeout: 20_000 }
      )
      .toBe("0:true");

    await page.mouse.move(4, 4);
    await page.keyboard.press("Escape");
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect.poll(async () => (await canvas.getAttribute("data-feed")) ?? "gone", { timeout: 40_000 }).toMatch(/^(closing|gone)$/);
    await expect.poll(async () => (await canvas.getAttribute("data-feed")) ?? "gone", { timeout: 40_000 }).toBe("gone");
    await expect(page.locator("html")).not.toHaveClass(/pet-grabbing/);
    expect(errors).toEqual([]);
    await context.close();
  });

  test("closing the bowl during a feed drag does not swallow the next click", async ({ browser }) => {
    dataDir = makeDataDir("feed-drag-close");
    server = await startServer(dataDir);
    run = startStreaming("workflow16", dataDir, 1);
    await waitForFile(dataDir);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    await page.goto(server.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    await expect(page.locator(TILE).first()).toBeVisible({ timeout: 30_000 });
    const canvas = page.locator(CANVAS);
    await expect.poll(async () => Number(await canvas.getAttribute("data-visible")), { timeout: 20_000 }).toBeGreaterThan(1);
    const button = page.locator(FEED);
    await page.mouse.move(4, 4);
    await page.keyboard.press("y");
    await expect(canvas).toHaveAttribute("data-feed", "open");
    await expect.poll(async () => (await bowl(page))?.state ?? "", { timeout: 5000 }).toBe("rest");
    const b = await bowl(page);
    expect(b).not.toBeNull();

    // Synthetic pointer events: no click follows the pointerup, like a touch drag or a release outside the window.
    const pointer = (type: string, x: number, y: number) =>
      page.evaluate(
        ([type, x, y]) => {
          const target = document.elementFromPoint(x, y) ?? document.body;
          target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 7, isPrimary: true, button: 0, pointerType: "touch" }));
        },
        [type, x, y] as const
      );
    await pointer("pointerdown", b?.x ?? 0, b?.heapY ?? 0);
    await expect(canvas).toHaveAttribute("data-token", "held");
    await expect(page.locator("html")).toHaveClass(/pet-grabbing/);
    await page.keyboard.press("y");
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await pointer("pointermove", 700, 500);
    await pointer("pointerup", 700, 500);
    await expect(page.locator("html")).not.toHaveClass(/pet-grabbing/);
    await page.waitForTimeout(150);

    await button.click();
    await expect(button, "the first real click after the drag reaches the button").toHaveAttribute("aria-pressed", "true");
    expect(errors).toEqual([]);
    await context.close();
  });

  test("y turns the pets on, with animations off Clawds wait at the bowl and still eat, Esc leaves the help first", async ({ browser }) => {
    dataDir = makeDataDir("feed-still");
    server = await startServer(dataDir);
    run = startStreaming("team", dataDir, 1);
    await waitForFile(dataDir);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    await page.addInitScript(() => localStorage.setItem("cockpit.pets", "0"));
    await page.goto(server.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    await expect(page.locator(TILE).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.locator(CANVAS)).toHaveCount(0);

    await page.locator('select[name="session"]').focus();
    await page.keyboard.press("y");
    await expect(page.locator(CANVAS), "y is ignored while typing in a select").toHaveCount(0);
    await page.locator("body").click({ position: { x: 5, y: 400 } });

    await page.keyboard.press("m");
    await page.keyboard.press("y");
    const canvas = page.locator(CANVAS);
    await expect(canvas).toHaveCount(1);
    expect(await page.evaluate(() => localStorage.getItem("cockpit.pets"))).toBe("1");
    await expect(page.locator(FEED)).toHaveAttribute("aria-pressed", "true");
    await expect(canvas).toHaveAttribute("data-mode", "still", { timeout: 5000 });
    await expect(canvas).toHaveAttribute("data-feed", "open");
    await expect.poll(async () => (await fedList(page)).filter((f) => f.phase === "wait").length, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
    const id = (await fedList(page)).find((f) => f.phase === "wait")?.id ?? "";
    expect(await feedToken(page, id, true)).toBe(1);
    await expect.poll(async () => (await fedOne(page, id))?.phase, { timeout: 5000 }).toBe("wait");

    await page.keyboard.press("h");
    await expect(page.locator('[data-testid="help-overlay"]')).toBeVisible();
    await expect(page.locator('[data-testid="help-keys"] kbd', { hasText: /^y$/ })).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-testid="help-overlay"]')).toHaveCount(0);
    await expect(page.locator(FEED), "Escape closed the help, not the bowl").toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await expect(page.locator(FEED)).toHaveAttribute("aria-pressed", "false");
    await expect.poll(async () => (await canvas.getAttribute("data-feed")) ?? "gone", { timeout: 5000 }).toBe("gone");

    await page.keyboard.press("y");
    await page.keyboard.press("p");
    await expect(page.locator(FEED), "turning the pets off closes the bowl").toHaveAttribute("aria-pressed", "false");
    expect(errors).toEqual([]);
    await context.close();
  });
});
