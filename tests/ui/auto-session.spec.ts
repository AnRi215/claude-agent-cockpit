import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { makeDataDir, removeDir, startServer, writeProbeLine, type TestServer } from "./helpers";

const PROJECT = "-work-alpha";

function sessionFile(dir: string, sessionId: string): string {
  return path.join(dir, PROJECT, `${sessionId}.jsonl`);
}

function line(sessionId: string, type: "user" | "assistant", content: unknown, ts: number): string {
  return `${JSON.stringify({
    type,
    uuid: `${sessionId}-${ts}`,
    sessionId,
    timestamp: new Date(ts).toISOString(),
    cwd: "/work/alpha",
    message: type === "user" ? { role: "user", content } : { role: "assistant", model: "claude-test", content, stop_reason: null }
  })}\n`;
}

function append(dir: string, sessionId: string, text: string): void {
  fs.mkdirSync(path.join(dir, PROJECT), { recursive: true });
  fs.appendFileSync(sessionFile(dir, sessionId), text);
}

async function shown(page: Page): Promise<string> {
  return (await page.locator('[data-testid="conn-indicator"]').getAttribute("title")) ?? "";
}

test.describe("automatic session by last input", () => {
  let dataDir = "";
  let server: TestServer | undefined;

  test.beforeEach(async () => {
    dataDir = makeDataDir("auto");
    const now = Date.now();
    append(dataDir, "sess-a", line("sess-a", "user", "Prompt A", now - 20_000));
    append(dataDir, "sess-a", line("sess-a", "assistant", [{ type: "text", text: "A antwortet" }], now - 19_000));
    append(dataDir, "sess-b", line("sess-b", "user", "Prompt B alt", now - 60_000));
    append(dataDir, "sess-b", line("sess-b", "assistant", [{ type: "text", text: "B antwortet" }], now - 59_000));
    server = await startServer(dataDir);
  });

  test.afterEach(async () => {
    await server?.stop();
    removeDir(dataDir);
  });

  test("activity in B keeps A, a new prompt in B switches to B", async ({ page }) => {
    await page.goto(server!.origin);
    await expect.poll(() => shown(page)).toContain("sess-a");

    for (let i = 0; i < 3; i++) {
      writeProbeLine({ target: dataDir, projectDir: PROJECT, sessionId: "sess-b", text: `Aktivität B ${i}` });
      await page.waitForTimeout(400);
    }
    append(dataDir, "sess-b", line("sess-b", "user", [{ type: "tool_result", tool_use_id: "t1", content: "ok" }], Date.now()));
    append(dataDir, "sess-b", line("sess-b", "user", "<system-reminder>x</system-reminder>", Date.now()));
    await page.waitForTimeout(2500);
    expect(await shown(page)).toContain("sess-a");

    append(dataDir, "sess-b", line("sess-b", "user", "Neue Eingabe in B", Date.now()));
    await expect.poll(() => shown(page), { timeout: 15_000 }).toContain("sess-b");
  });
});
