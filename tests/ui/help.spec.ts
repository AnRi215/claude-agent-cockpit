import { expect, test } from "@playwright/test";
import { MASTER, TILE, generateOnce, makeDataDir, removeDir, shot, startServer, startStreaming, trackPageErrors, waitForFile, type StreamingRun, type TestServer } from "./helpers";

const OVERLAY = '[data-testid="help-overlay"]';
const TOGGLE = '[data-testid="help-toggle"]';

test.describe("help overlay", () => {
  let dataDir = "";
  let server: TestServer | undefined;
  let run: StreamingRun | undefined;

  test.afterEach(async () => {
    await run?.stop();
    run = undefined;
    await server?.stop();
    removeDir(dataDir);
  });

  test("h opens the help, Escape closes it, focus is trapped and returns, h is ignored in a select", async ({ browser }) => {
    dataDir = makeDataDir("help");
    server = await startServer(dataDir);
    run = startStreaming("team", dataDir, 1);
    await waitForFile(dataDir);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    await page.goto(server.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    await expect(page.locator(TILE).first()).toBeVisible({ timeout: 30_000 });

    const toggle = page.locator(TOGGLE);
    await expect(toggle).toHaveAttribute("data-key", "h");
    await expect(toggle).toHaveText("hilfe");
    await expect(page.locator("header.header .toggles [data-key]")).toHaveCount(5);
    expect(await page.locator("header.header .toggles [data-key]").evaluateAll((els) => els.map((e) => e.getAttribute("data-key")))).toEqual(["c", "v", "f", "y", "h"]);
    await expect(page.locator('header.header [data-key="v"]')).toHaveText("modus");
    await expect(page.locator('[data-testid="pet-toggle"]')).toHaveCount(0);
    await expect(page.locator('header.header [data-key="c"]')).toHaveText("farbe");
    const color = page.locator('[data-testid="color-toggle"]');
    const html = page.locator("html");
    await expect(color).toHaveAttribute("data-mode", "auto");
    await expect(color).toHaveAccessibleName("Farbe: Auto (wie das System)");
    await expect(html).not.toHaveClass(/theme-light/);
    await page.emulateMedia({ colorScheme: "light" });
    await expect(html).toHaveClass(/theme-light/);
    await expect(color).toHaveAttribute("data-theme", "light");
    await page.keyboard.press("c");
    await expect(color).toHaveAttribute("data-mode", "dark");
    await expect(color).toHaveAccessibleName("Farbe: dunkel");
    await expect(html).not.toHaveClass(/theme-light/);
    await page.keyboard.press("c");
    await expect(color).toHaveAttribute("data-mode", "light");
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(html, "a fixed mode ignores the system").toHaveClass(/theme-light/);
    await page.reload();
    await expect(page.locator('[data-testid="color-toggle"]'), "the mode survives a reload").toHaveAttribute("data-mode", "light");
    await expect(html).toHaveClass(/theme-light/);
    await page.keyboard.press("c");
    await expect(color).toHaveAttribute("data-mode", "auto");
    await expect(html).not.toHaveClass(/theme-light/);
    await expect(page.locator(TILE).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("combobox", { name: "Session" }).locator('option[value=""]')).toHaveText("Automatisch");
    const headerFit = await page.$eval("header.header", (el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
    expect(headerFit.sw, "header still fits one row").toBeLessThanOrEqual(headerFit.cw + 1);

    await page.keyboard.press("h");
    const overlay = page.locator(OVERLAY);
    await expect(overlay).toBeVisible();
    await expect(overlay).toHaveAttribute("aria-modal", "true");
    await expect(overlay.locator('[data-testid="help-role"] .chip')).toHaveText(["MASTER", "AGENT", "WORKER", "EXPLORE", "PLAN", "TASK"]);
    const keys = overlay.locator('[data-testid="help-keys"]');
    for (const k of ["a", "z", "1", "m", "c", "v", "e", "f", "h", "?", "p", "y", "Esc"]) await expect(keys.locator("kbd", { hasText: new RegExp(`^${k.replace("?", "\\?")}$`) })).toHaveCount(1);
    for (const status of ["Arbeitet…", "Wartet…", "Fertig", "Fehlgeschlagen"]) await expect(overlay).toContainText(status);
    await expect(overlay.locator(".help-h")).toHaveText(["Rollen und Farben", "Status", "Textstrom", "Bedienung", "Token und Kontingent", "Shortcuts"]);
    await expect(overlay.locator('[data-testid="help-fail"] dt')).toHaveText("✕Fehler");
    await expect(overlay.locator('[data-testid="help-fail"] dd')).toContainText("Tasks");
    await expect(overlay.locator('[data-testid="help-view-note"]')).toHaveText("v wirkt nur, wenn nicht alle Agents nebeneinander passen.");
    await expect(overlay.locator('[data-testid="help-auto"]')).toHaveText("Automatisch: Session mit der jüngsten getippten Master-Eingabe; wechselt erst bei einer neueren.");
    const text = (await overlay.textContent()) ?? "";
    for (const gone of ["keine Spalte", "(Typ", "Clawd-Pet", "Hinweise", "Tasten"]) expect(text, gone).not.toContain(gone);
    expect(await overlay.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    await page.waitForTimeout(400);
    await page.screenshot({ path: shot("help-1440x900.png") });

    const box = await overlay.boundingBox();
    expect(box!.width).toBeLessThanOrEqual(761);
    expect(box!.height).toBeLessThanOrEqual(900 * 0.8 + 1);

    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Tab");
      expect(await overlay.evaluate((el) => el.contains(document.activeElement)), "Tab stays inside").toBe(true);
    }
    await page.keyboard.press("Shift+Tab");
    expect(await overlay.evaluate((el) => el.contains(document.activeElement)), "Shift+Tab stays inside").toBe(true);

    await page.keyboard.press("a");
    await expect(page.locator(".app")).toHaveAttribute("data-only-active", "false");

    await page.keyboard.press("Escape");
    await expect(overlay).toHaveCount(0);
    await expect(toggle).toBeFocused();

    await toggle.click();
    await expect(overlay).toBeVisible();
    await page.locator(".help-close").click();
    await expect(overlay).toHaveCount(0);
    await expect(toggle).toBeFocused();

    await page.emulateMedia({ colorScheme: "light" });
    await page.keyboard.press("?");
    await expect(overlay).toBeVisible();
    await page.waitForTimeout(400);
    await page.screenshot({ path: shot("help-1440x900-light.png") });
    await page.keyboard.press("h");
    await expect(overlay).toHaveCount(0);

    await page.getByRole("combobox", { name: "Projekt" }).focus();
    await page.keyboard.press("h");
    await page.waitForTimeout(200);
    await expect(overlay).toHaveCount(0);

    expect(errors).toEqual([]);
    await context.close();
  });

  test("hidden keys a, z, m and e still work without header buttons", async ({ browser }) => {
    dataDir = makeDataDir("help-keys");
    server = await startServer(dataDir);
    await generateOnce("team", dataDir);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    const page = await context.newPage();
    await page.goto(server.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    const app = page.locator(".app");
    await expect(page.locator('[data-testid="strip-area"]')).toBeVisible();
    await page.keyboard.press("a");
    await expect(app).toHaveAttribute("data-only-active", "true");
    await expect(page.locator('[data-testid="strip-area"]')).toHaveCount(0);
    await page.keyboard.press("a");
    await expect(page.locator('[data-testid="strip-area"]')).toBeVisible();
    const before = await page.evaluate(() => document.documentElement.classList.contains("no-anim"));
    await page.keyboard.press("m");
    await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains("no-anim"))).toBe(!before);
    await page.keyboard.press("m");
    await page.keyboard.press("z");
    await page.getByRole("combobox", { name: "Session" }).selectOption({ index: 1 });
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const download = page.waitForEvent("download");
    await page.keyboard.press("e");
    expect((await download).suggestedFilename()).toMatch(/^cockpit-.+\.txt$/);
    await context.close();
  });

  test("failed background tasks count as Fehler in the header", async ({ browser }) => {
    dataDir = makeDataDir("help-fail");
    server = await startServer(dataDir);
    await generateOnce("team", dataDir);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.goto(server.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    const failedCards = page.locator('[data-testid="strip-area"] [data-status="failed"]');
    await expect(failedCards.first()).toBeVisible();
    await expect(page.locator('[data-testid="header-failed"]')).toHaveText(/^2\s*Fehler$/);
    await expect(page.locator('[data-testid="header-failed"]')).toHaveAttribute("title", "2 Fehler: gescheiterte Agents und Tasks");
    await context.close();
  });

  test("language follows the browser, the DE | EN switch persists and re-renders", async ({ browser }) => {
    dataDir = makeDataDir("help-lang");
    server = await startServer(dataDir);
    await generateOnce("single", dataDir);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US" });
    const page = await context.newPage();
    await page.goto(server.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    const toggle = page.locator(TOGGLE);
    await expect(toggle).toHaveText("help");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.locator('header.header [data-key="c"]')).toHaveText("color");
    const lines = page.locator('[data-testid="status-line"] .status-text');
    await expect(lines.first()).toBeVisible();
    for (const text of await lines.allTextContents()) expect(["Working…", "Waiting…", "Queued", "Done", "Failed", "Status unclear"]).toContain(text);

    await toggle.click();
    const overlay = page.locator(OVERLAY);
    await expect(overlay.locator(".help-title")).toHaveText("Help");
    await expect(overlay.locator(".help-h").last()).toHaveText("Shortcuts");
    await page.waitForTimeout(300);
    await page.screenshot({ path: shot("help-1440x900-en.png") });
    const de = overlay.getByRole("button", { name: "DE", exact: true });
    const en = overlay.getByRole("button", { name: "EN", exact: true });
    await expect(en).toHaveAttribute("aria-pressed", "true");
    await de.click();
    await expect(de).toHaveAttribute("aria-pressed", "true");
    await expect(overlay.locator(".help-title")).toHaveText("Hilfe");
    await expect(toggle).toHaveText("hilfe");
    await expect(page.locator("html")).toHaveAttribute("lang", "de");
    for (const text of await lines.allTextContents()) expect(["Arbeitet…", "Wartet…", "Geplant", "Fertig", "Fehlgeschlagen", "Status unklar"]).toContain(text);
    expect(await overlay.evaluate((el) => el.contains(document.activeElement)), "focus stays in the help").toBe(true);

    await page.reload();
    await expect(page.locator(MASTER)).toBeVisible();
    await expect(toggle).toHaveText("hilfe");
    await toggle.click();
    await overlay.getByRole("button", { name: "EN", exact: true }).click();
    await expect(toggle).toHaveText("help");
    await page.keyboard.press("Escape");
    await expect(overlay).toHaveCount(0);
    await context.close();
  });
});
