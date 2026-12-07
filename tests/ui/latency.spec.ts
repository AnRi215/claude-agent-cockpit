import http from "node:http";
import { expect, test, type Page } from "@playwright/test";
import { MASTER, TILE, generateOnce, makeDataDir, mergeResult, percentile, removeDir, startServer, writeProbeLine, type SimSession, type TestServer } from "./helpers";

const REPEATS = 10;

function median(values: number[]): number {
  return percentile(values, 50);
}

function postHook(server: TestServer, body: unknown): Promise<number> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request(
      {
        host: "127.0.0.1",
        port: server.port,
        path: "/hook?src=cockpit",
        method: "POST",
        headers: { host: `127.0.0.1:${server.port}`, "content-type": "application/json", "content-length": Buffer.byteLength(payload) }
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode ?? 0));
      }
    );
    req.on("error", reject);
    req.end(payload);
  });
}

async function armWatcher(page: Page, selector: string, marker: string): Promise<void> {
  await page.evaluate(
    ({ selector, marker }) => {
      const w = window as unknown as Record<string, unknown>;
      w.__probe = new Promise<number>((resolve) => {
        const check = (): boolean => {
          const nodes = document.querySelectorAll(selector);
          for (const n of nodes) {
            if ((n.textContent ?? "").includes(marker)) {
              resolve(Date.now());
              return true;
            }
          }
          return false;
        };
        const mo = new MutationObserver(() => {
          if (check()) mo.disconnect();
        });
        mo.observe(document.body, { subtree: true, childList: true, characterData: true });
        if (check()) mo.disconnect();
        setTimeout(() => {
          mo.disconnect();
          resolve(-1);
        }, 8000);
      });
    },
    { selector, marker }
  );
}

async function collectProbe(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __probe: Promise<number> }).__probe);
}

test.describe("latency", () => {
  let dataDir = "";
  let server: TestServer | undefined;
  let sessions: SimSession[] = [];
  let agentId = "";
  let session: SimSession | undefined;

  test.beforeEach(async ({ page }) => {
    dataDir = makeDataDir("latency");
    server = await startServer(dataDir);
    sessions = await generateOnce("team", dataDir);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto(server.origin);
    await expect(page.locator(MASTER)).toBeVisible();
    const active = page.locator(`${TILE}[data-status="running"], ${TILE}[data-status="waiting"]`).first();
    await expect(active).toBeVisible();
    agentId = (await active.getAttribute("data-agent-id")) as string;
    session = sessions.find((s) => s.agentIds.includes(agentId));
    expect(session).toBeTruthy();
  });

  test.afterEach(async () => {
    await server?.stop();
    removeDir(dataDir);
  });

  test("without hooks: transcript line to DOM under 3 s (p95)", async ({ page }) => {
    const times: number[] = [];
    for (let i = 0; i < REPEATS; i++) {
      const marker = `PROBE-NOHOOK-${i}-${Math.random().toString(36).slice(2, 8)}`;
      await armWatcher(page, `${TILE}[data-agent-id="${agentId}"]`, marker);
      const { writtenAt } = writeProbeLine({ target: dataDir, projectDir: session!.projectDir, sessionId: session!.sessionId, agentId, text: marker });
      const seenAt = await collectProbe(page);
      expect(seenAt, `marker ${marker} never appeared`).toBeGreaterThan(0);
      times.push(seenAt - writtenAt);
      await page.waitForTimeout(500 + Math.floor(Math.random() * 700));
    }
    const result = { runs: times, medianMs: median(times), p95Ms: percentile(times, 95), maxMs: Math.max(...times) };
    mergeResult("latency.json", "withoutHooks", result);
    console.log(`latency without hooks: ${JSON.stringify(result)}`);
    expect(result.p95Ms).toBeLessThan(3000);
  });

  test("with hooks: PreToolUse to action row under 1 s (p95)", async ({ page }) => {
    const times: number[] = [];
    const transcriptPath = `/sim/home/.claude/projects/${session!.projectDir}/${session!.sessionId}.jsonl`;
    for (let i = 0; i < REPEATS; i++) {
      const marker = `probehook${i}x${Math.random().toString(36).slice(2, 8)}`;
      await armWatcher(page, `${TILE}[data-agent-id="${agentId}"] .tile-action`, marker);
      const sentAt = Date.now();
      const status = await postHook(server!, {
        session_id: session!.sessionId,
        transcript_path: transcriptPath,
        cwd: "/work/probe",
        hook_event_name: "PreToolUse",
        agent_id: `agent-${agentId}`,
        agent_type: "general-purpose",
        tool_name: "Bash",
        tool_input: { command: marker },
        tool_use_id: `toolu_probe_${i}`
      });
      expect(status).toBe(200);
      const seenAt = await collectProbe(page);
      expect(seenAt, `marker ${marker} never appeared`).toBeGreaterThan(0);
      times.push(seenAt - sentAt);
      await page.waitForTimeout(500 + Math.floor(Math.random() * 700));
    }
    const result = { runs: times, medianMs: median(times), p95Ms: percentile(times, 95), maxMs: Math.max(...times) };
    mergeResult("latency.json", "withHooks", result);
    console.log(`latency with hooks: ${JSON.stringify(result)}`);
    expect(result.p95Ms).toBeLessThan(1000);
  });
});
