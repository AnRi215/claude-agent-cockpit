import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { iconSvg } from "../packaging/lib.mjs";

process.env.PLAYWRIGHT_BROWSERS_PATH ??= "0";

export async function renderPngs(targets) {
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch({ channel: "chromium" });
  try {
    for (const [size, file] of targets) {
      mkdirSync(dirname(file), { recursive: true });
      const page = await browser.newPage({ viewport: { width: size, height: size } });
      await page.setContent(`<html><body style="margin:0;background:transparent">${iconSvg(size)}</body></html>`);
      const png = await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
      writeFileSync(file, png);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = resolve(dirname(fileURLToPath(import.meta.url)), "../web/public");
  await renderPngs([
    [180, `${out}/apple-touch-icon.png`],
    [192, `${out}/icon-192.png`],
    [512, `${out}/icon-512.png`]
  ]);
}
