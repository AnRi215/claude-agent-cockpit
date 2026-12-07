import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { MASTER, generateOnce, makeDataDir, removeDir, startServer } from "./helpers";

test.describe("empty and error states", () => {
  test("empty data dir shows the path", async ({ page }) => {
    const dir = makeDataDir("empty");
    const server = await startServer(dir);
    try {
      await page.goto(server.origin);
      const box = page.locator('[data-testid="source-error"], [data-testid="empty-state"]').first();
      await expect(box).toBeVisible();
      const testid = await box.getAttribute("data-testid");
      expect(testid).toBe("source-error");
      await expect(box).toContainText(dir);
      await expect(box).toContainText("leer");
    } finally {
      await server.stop();
      removeDir(dir);
    }
  });

  test("nonexistent data dir mentions the path", async ({ page }) => {
    const dir = makeDataDir("missing");
    const missing = path.join(dir, "does-not-exist");
    const server = await startServer(missing);
    try {
      await page.goto(server.origin);
      const box = page.locator('[data-testid="source-error"]');
      await expect(box).toBeVisible();
      await expect(box).toContainText(missing);
      await expect(box).toContainText("nicht gefunden");
    } finally {
      await server.stop();
      removeDir(dir);
    }
  });

  test("project directory without sessions shows an empty or source state with the path", async ({ page }) => {
    const dir = makeDataDir("noproj");
    fs.mkdirSync(path.join(dir, "-work-empty-project"), { recursive: true });
    const server = await startServer(dir);
    try {
      await page.goto(server.origin);
      const box = page.locator('[data-testid="source-error"], [data-testid="empty-state"]').first();
      await expect(box).toBeVisible();
      if ((await box.getAttribute("data-testid")) === "source-error") await expect(box).toContainText(dir);
      await expect(page.locator(MASTER)).toHaveCount(0);
    } finally {
      await server.stop();
      removeDir(dir);
    }
  });

  test("only sessions outside the history window show the empty state", async ({ page }) => {
    const dir = makeDataDir("old");
    await generateOnce("single", dir);
    const old = new Date(Date.now() - 72 * 3_600_000);
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        fs.utimesSync(p, old, old);
      }
    };
    walk(dir);
    const server = await startServer(dir);
    try {
      await page.goto(server.origin);
      await expect(page.locator('[data-testid="empty-state"]')).toBeVisible();
      await expect(page.locator('[data-testid="source-error"]')).toHaveCount(0);
    } finally {
      await server.stop();
      removeDir(dir);
    }
  });
});
