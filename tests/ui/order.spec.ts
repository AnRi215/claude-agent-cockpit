import { expect, test } from "@playwright/test";
import { MASTER, TILE, generateOnce, makeDataDir, removeDir, startServer, trackPageErrors, writeProbeLine, type TestServer } from "./helpers";

const LANE = '[data-testid="agent-lane"]';

test.describe("automatic lane order", () => {
  let dataDir = "";
  let server: TestServer | undefined;

  test.beforeEach(async () => {
    dataDir = makeDataDir("order");
    server = await startServer(dataDir);
  });

  test.afterEach(async () => {
    await server?.stop();
    removeDir(dataDir);
  });

  test("agents that write lines move to the front, idle agents do not jump back and forth", async ({ browser }) => {
    test.setTimeout(120_000);
    const sessions = await generateOnce("workflow16", dataDir);
    const session = sessions[0]!;
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    const errors = trackPageErrors(page);
    await page.goto(server!.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    await expect(page.locator(TILE).first()).toBeVisible();
    await page.mouse.move(4, 4);
    await page.waitForTimeout(3000);
    const lane = page.locator(LANE);
    const order = async () => ((await lane.getAttribute("data-order")) ?? "").split(",").filter(Boolean);
    const initial = await order();
    expect(initial.length).toBeGreaterThanOrEqual(16);
    const busy = initial.slice(3, 5);
    const idle = initial[0] as string;
    for (const id of [...busy, idle]) await expect(page.locator(`${TILE}[data-agent-id="${id}"]`)).toHaveAttribute("data-status", "running");
    const samples: string[][] = [];
    const idlePositions: number[] = [];
    const started = Date.now();
    let n = 0;
    while (Date.now() - started < 40_000) {
      for (const agentId of busy) writeProbeLine({ target: dataDir, projectDir: session.projectDir, sessionId: session.sessionId, agentId, text: `Arbeit ${n} von ${agentId.slice(0, 5)}` });
      n += 1;
      await page.waitForTimeout(500);
      const current = await order();
      samples.push(current);
      idlePositions.push(current.indexOf(idle));
    }
    const final = await order();
    for (const id of busy) {
      expect(final.indexOf(id), "active agents end up at the front").toBeLessThan(4);
      expect(final.indexOf(id), "active agents pass the idle one").toBeLessThan(final.indexOf(idle));
    }
    expect(new Set(final).size).toBe(initial.length);
    let changes = 0;
    for (let i = 1; i < idlePositions.length; i++) {
      const before = idlePositions[i - 1] as number;
      const now = idlePositions[i] as number;
      expect(now, "an idle agent only ever moves back").toBeGreaterThanOrEqual(before);
      if (now !== before) changes += 1;
    }
    expect(changes).toBeLessThanOrEqual(2);
    const stamps: number[] = [];
    for (let i = 1; i < samples.length; i++) if ((samples[i] as string[]).join(",") !== (samples[i - 1] as string[]).join(",")) stamps.push(i);
    expect(stamps.length, "changes are batched into few reorders").toBeLessThanOrEqual(3);
    for (let i = 1; i < stamps.length; i++) expect(((stamps[i] as number) - (stamps[i - 1] as number)) * 500, "at least about ten seconds between reorders").toBeGreaterThanOrEqual(8000);
    expect(errors).toEqual([]);
    await context.close();
  });
});
