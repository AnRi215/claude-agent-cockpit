import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { MASTER, STRIP, TILE, generateOnce, makeDataDir, removeDir, startServer, trackPageErrors, type TestServer } from "./helpers";

function agentIdsOnDisk(sessionDir: string): Set<string> {
  const ids = new Set<string>();
  const walk = (d: string): void => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        walk(p);
        continue;
      }
      const m = /^agent-(.+?)\.(jsonl|meta\.json)$/.exec(e.name);
      if (m?.[1] && e.name !== "journal.jsonl") ids.add(m[1]);
    }
  };
  walk(path.join(sessionDir, "subagents"));
  return ids;
}

test.describe("chaos", () => {
  let dataDir = "";
  let server: TestServer | undefined;

  test.beforeEach(async () => {
    dataDir = makeDataDir("chaos");
    server = await startServer(dataDir);
  });

  test.afterEach(async () => {
    await server?.stop();
    removeDir(dataDir);
  });

  test("broken lines do not crash, helpers are hidden, markup renders literally", async ({ browser }) => {
    const sessions = await generateOnce("chaos", dataDir, undefined, `${server!.origin}/hook?src=cockpit`);
    expect(sessions.length).toBeGreaterThanOrEqual(3);
    await new Promise((r) => setTimeout(r, 2200));
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    const dialogs: string[] = [];
    page.on("dialog", async (d) => {
      dialogs.push(d.message());
      await d.dismiss();
    });
    let literalSeen = false;
    let helperMismatch: string[] = [];

    for (const s of sessions) {
      const key = `${s.projectDir}/${s.sessionId}`;
      await page.goto(`${server!.origin}/#s=${encodeURIComponent(key)}`);
      await page.reload();
      await expect(page.locator(MASTER)).toBeVisible();
      const onDisk = agentIdsOnDisk(path.join(dataDir, s.projectDir, s.sessionId));
      await page.waitForTimeout(1500);
      await expect(async () => {
        const n = await page.locator(`${TILE}, ${STRIP}`).count();
        expect(n).toBe(onDisk.size);
      }).toPass({ timeout: 10_000 });
      const domIds = await page.$$eval(`${TILE}, ${STRIP}`, (els) => els.map((e) => e.getAttribute("data-agent-id") ?? ""));
      expect(new Set(domIds).size).toBe(domIds.length);
      for (const id of s.agentIds) expect(domIds, `simulator agent ${id} rendered`).toContain(id);
      const extras = domIds.filter((id) => !s.agentIds.includes(id));
      helperMismatch = helperMismatch.concat(extras);
      for (const id of domIds) expect(onDisk.has(id)).toBe(true);
      const text = await page.evaluate(() => document.body.innerText);
      if (text.includes("<script>alert(1)</script>")) literalSeen = true;
      const injected = await page.locator(`${TILE} script, ${STRIP} script, ${MASTER} script, main script`).count();
      expect(injected).toBe(0);
    }

    expect(literalSeen, "<script> text rendered literally").toBe(true);
    expect(dialogs).toEqual([]);
    expect(errors).toEqual([]);
    const inline = await page.evaluate(() => document.querySelectorAll("script:not([src])").length);
    expect(inline).toBe(0);
    const dbg = (await (await fetch(`${server!.origin}/api/debug`)).json()) as { ignoredHelperAgents: number; skippedLines: Record<string, number> };
    expect(dbg.ignoredHelperAgents).toBeGreaterThanOrEqual(1);
    expect(Object.values(dbg.skippedLines).reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(1);
    test.info().annotations.push({ type: "extra-ids", description: helperMismatch.join(",") });
    test.info().annotations.push({ type: "debug", description: JSON.stringify(dbg) });
    await context.close();
  });
});
