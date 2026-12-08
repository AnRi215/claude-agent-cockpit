import { spawn, spawnSync } from "node:child_process";
import http from "node:http";
import net from "node:net";
import { rm } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BatchEvent, HelloEvent, QuotaEvent, SnapshotEvent } from "../../shared/protocol.js";
import { buildApp, type BuiltApp } from "../../server/src/app.js";
import { loadConfig } from "../../server/src/config.js";
import { agentPath, appendLines, makeTmp, masterPath, promptLine, writeLines } from "./helpers.js";
import { SseClient } from "./sse-client.js";
import { statuslineCommand as commandFor } from "../../hooks/install-hooks.mjs";

process.env["COCKPIT_LOG"] = "silent";

let root: string;
let built: BuiltApp;
let port: number;
let clients: SseClient[] = [];

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
    s.on("error", reject);
  });
}

async function start(): Promise<void> {
  port = await freePort();
  built = await buildApp(
    loadConfig({
      COCKPIT_DATA_DIR: root,
      COCKPIT_LISTEN_HOST: "127.0.0.1",
      COCKPIT_LISTEN_PORT: String(port),
      COCKPIT_PORT: String(port),
      COCKPIT_POLL_MS: "50",
      COCKPIT_STATIC_DIR: root + "/no-static"
    })
  );
  await built.app.listen({ host: "127.0.0.1", port });
}

function sse(path: string): SseClient {
  const c = new SseClient(port, path);
  clients.push(c);
  return c;
}

function url(path: string): string {
  return `http://127.0.0.1:${port}${path}`;
}

function post(path: string, body: string, headers: Record<string, string> = { "content-type": "application/json" }): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path, method: "POST", headers: { Host: `127.0.0.1:${port}`, ...headers, "content-length": Buffer.byteLength(body) } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), headers: res.headers }));
      }
    );
    req.on("error", reject);
    req.end(body);
  });
}

function runShell(
  cmd: string,
  input: string,
  opts: { shell?: string; env?: NodeJS.ProcessEnv } = {}
): Promise<{ stdout: string; status: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(opts.shell ?? "sh", ["-c", cmd], { stdio: ["pipe", "pipe", "ignore"], env: opts.env ?? process.env });
    let stdout = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d: string) => {
      stdout += d;
    });
    child.on("error", reject);
    child.on("close", (status) => resolve({ stdout, status }));
    child.stdin.end(input);
  });
}

function statusBody(extra: Record<string, unknown> = {}): string {
  const sec = Math.floor(Date.now() / 1000);
  return JSON.stringify({
    session_id: "S1",
    model: { id: "claude-test", display_name: "Test" },
    rate_limits: {
      five_hour: { used_percentage: 41.6, resets_at: sec + 3600 },
      seven_day: { used_percentage: 18.2, resets_at: sec + 86_400 }
    },
    ...extra
  });
}

function usageLine(id: string, ts: number, output: number, content: unknown[]): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: new Date(ts).toISOString(),
    cwd: "/work/alpha",
    message: { id, role: "assistant", model: "m", content, usage: { input_tokens: 10, output_tokens: output, cache_read_input_tokens: 1000, cache_creation_input_tokens: 100 } }
  });
}

function split(id: string, output: number, ts: number): string[] {
  return [usageLine(id, ts, output, [{ type: "text", text: "a" }]), usageLine(id, ts, output + 5, [{ type: "tool_use", id: `tu-${id}`, name: "Read", input: {} }])];
}

beforeEach(async () => {
  root = await makeTmp();
  clients = [];
});

afterEach(async () => {
  for (const c of clients) c.close();
  await built.close();
  await rm(root, { recursive: true, force: true });
});

describe("token usage over SSE", () => {
  it("delivers per-agent and session usage in snapshot and batches, counting each message id once", async () => {
    const t = Date.now() - 5000;
    await writeLines(masterPath(root, "proj", "S1"), [promptLine("go", t), ...split("msg_m1", 20, t + 100)]);
    await writeLines(agentPath(root, "proj", "S1", "a1"), split("msg_a1", 40, t + 200));
    await start();
    await built.scanner.scanOnce();
    const c = sse("/api/stream?session=proj/S1");
    await c.connect();
    const snap = (await c.waitFor((e) => e.event === "snapshot" && (e.data as SnapshotEvent).detail !== null)).data as SnapshotEvent;
    expect(snap.detail?.master.usage).toEqual({ input: 10, output: 25, cacheRead: 1000, cacheWrite: 100 });
    expect(snap.detail?.agents.find((a) => a.id === "a1")?.usage).toEqual({ input: 10, output: 45, cacheRead: 1000, cacheWrite: 100 });
    expect(snap.detail?.summary.usage).toEqual({ input: 20, output: 70, cacheRead: 2000, cacheWrite: 200 });
    const from = c.events.length;
    await appendLines(agentPath(root, "proj", "S1", "a1"), [usageLine("msg_a1", Date.now(), 60, [{ type: "text", text: "late block" }])]);
    await built.scanner.scanOnce();
    const batch = (await c.waitFor((e) => e.event === "batch" && (e.data as BatchEvent).agents.some((a) => a.id === "a1" && a.usage?.output === 60), 5000, from)).data as BatchEvent;
    expect(batch.summary?.usage).toEqual({ input: 20, output: 85, cacheRead: 2000, cacheWrite: 200 });
  });
});

describe("statusline endpoint", () => {
  it("answers with a short status line and broadcasts the quota over SSE", async () => {
    await start();
    const c = sse("/api/stream");
    await c.connect();
    const hello = (await c.waitFor((e) => e.event === "hello")).data as HelloEvent;
    expect(hello.quota).toBeNull();
    const r = await post("/statusline?src=cockpit", statusBody());
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toMatch(/^text\/plain/);
    expect(r.headers["access-control-allow-origin"]).toBeUndefined();
    expect(r.body).toBe("Cockpit · 5h 42 % · 7d 18 %\n");
    const q = (await c.waitFor((e) => e.event === "quota")).data as QuotaEvent;
    expect(q.fiveHour?.usedPct).toBeCloseTo(41.6);
    expect(q.sevenDay?.usedPct).toBeCloseTo(18.2);
    expect(q.fiveHour!.resetsAt).toBeGreaterThan(Date.now());
    const late = sse("/api/stream");
    await late.connect();
    const hello2 = (await late.waitFor((e) => e.event === "hello")).data as HelloEvent;
    expect(hello2.quota?.fiveHour?.usedPct).toBeCloseTo(41.6);
    const dbg = (await (await fetch(url("/api/debug"))).json()) as Record<string, unknown>;
    expect(dbg["statuslineReceived"]).toBe(1);
    expect(dbg["statuslineWithQuota"]).toBe(1);
    expect(JSON.stringify(dbg)).not.toContain("claude-test");
  });

  it("prints only the name without rate limits and keeps the previous quota", async () => {
    await start();
    await post("/statusline", statusBody());
    const r = await post("/statusline", JSON.stringify({ session_id: "S1", model: { display_name: "Test" } }));
    expect(r.status).toBe(200);
    expect(r.body).toBe("Cockpit\n");
    expect(built.quota.current()?.fiveHour?.usedPct).toBeCloseTo(41.6);
  });

  it("rejects garbage, wrong content types and oversized bodies without storing anything", async () => {
    await start();
    const json = { "content-type": "application/json" };
    const cases: Array<[string, Record<string, string>, number]> = [
      ["{nope", json, 400],
      ["[1,2]", json, 400],
      ["null", json, 400],
      [statusBody(), { "content-type": "text/plain" }, 415],
      [statusBody(), {}, 415],
      [JSON.stringify({ pad: "x".repeat(70 * 1024), rate_limits: { five_hour: { used_percentage: 99, resets_at: 2e9 } } }), json, 413]
    ];
    for (const [payload, headers, status] of cases) {
      const r = await post("/statusline", payload, headers);
      expect(r.status, String(status)).toBe(status);
      expect(r.body).toBe("");
    }
    expect(built.quota.current()).toBeNull();
    const dbg = (await (await fetch(url("/api/debug"))).json()) as { statuslineRejected: Record<string, number> };
    expect(dbg.statuslineRejected).toEqual({ json: 1, shape: 2, "content-type": 2, size: 1 });
  });

  it("clamps or drops out-of-range values", async () => {
    await start();
    const sec = Math.floor(Date.now() / 1000);
    const r = await post("/statusline", JSON.stringify({ rate_limits: { five_hour: { used_percentage: 250, resets_at: sec + 60 }, seven_day: { used_percentage: 5, resets_at: "soon" } } }));
    expect(r.body).toBe("Cockpit · 5h 100 %\n");
    expect(built.quota.current()).toMatchObject({ fiveHour: { usedPct: 100 } });
    expect(built.quota.current()?.sevenDay).toBeUndefined();
  });

  it("works with the exact curl one-liner the installer writes", async () => {
    await start();
    const res = await runShell(commandFor(port), statusBody());
    expect(res.status).toBe(0);
    expect(res.stdout).toBe("Cockpit · 5h 42 % · 7d 18 %\n");
  });

  it("the one-liner bypasses a configured proxy in every available shell", async () => {
    await start();
    expect(commandFor(port)).toContain("--noproxy '*'");
    let proxied = 0;
    const proxy = http.createServer((_req, res) => {
      proxied++;
      res.end("from proxy\n");
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const proxyUrl = `http://127.0.0.1:${(proxy.address() as net.AddressInfo).port}`;
    const env = { ...process.env, http_proxy: proxyUrl, HTTP_PROXY: proxyUrl, ALL_PROXY: proxyUrl, all_proxy: proxyUrl, NO_PROXY: "", no_proxy: "" };
    try {
      const shells = ["sh", "bash", "zsh"].filter((sh) => spawnSync(sh, ["-c", "true"]).status === 0);
      expect(shells).toContain("sh");
      for (const shell of shells) {
        const res = await runShell(commandFor(port), statusBody(), { shell, env });
        expect(res.status, shell).toBe(0);
        expect(res.stdout, shell).toBe("Cockpit · 5h 42 % · 7d 18 %\n");
      }
      // Control: without --noproxy curl really would have used the proxy.
      const control = await runShell(commandFor(port).replace("--noproxy '*' ", ""), statusBody(), { env });
      expect(control.stdout).toBe("from proxy\n");
      expect(proxied).toBe(1);
    } finally {
      await new Promise<void>((resolve) => proxy.close(() => resolve()));
    }
  });

  it("the one-liner prints nothing and exits 0 when the cockpit is down", async () => {
    await start();
    const dead = await freePort();
    const res = await runShell(commandFor(dead), statusBody());
    expect(res.status).toBe(0);
    expect(res.stdout).toBe("");
  });
});
