import { defineConfig } from "@playwright/test";

process.env.PLAYWRIGHT_BROWSERS_PATH ??= "0";

export default defineConfig({
  testDir: "tests/ui",
  workers: 1,
  fullyParallel: false,
  reporter: "list",
  timeout: 120_000,
  expect: { timeout: 10_000 },
  outputDir: "test-results",
  use: {
    browserName: "chromium",
    channel: "chromium",
    headless: true,
    locale: "de-DE",
    colorScheme: "dark"
  }
});
