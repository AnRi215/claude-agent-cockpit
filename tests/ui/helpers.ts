import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";
import { runScenario, writeProbeLine } from "../../simulator/lib.mjs";

export { writeProbeLine };

export const ROOT = path.resolve(import.meta.dirname, "../..");
export const SHOTS = process.env.COCKPIT_UPDATE_SCREENSHOTS === "1" ? path.join(ROOT, "docs/screenshots") : path.join(ROOT, "tmp/screenshots");
export const RESULTS = path.join(ROOT, "tmp/results");

export interface TestServer {
  port: number;
  origin: string;
  dataDir: string;
  pid: number;
  stop: () => Promise<void>;
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

export function makeDataDir(label: string): string {
  const base = path.join(ROOT, "tmp");
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, `ui-${label}-`));
}

export function removeDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

export async function startServer(dataDir: string, extraEnv: Record<string, string> = {}): Promise<TestServer> {
  const port = await freePort();
  const child: ChildProcess = spawn(process.execPath, [path.join(ROOT, "dist/server/server/src/main.js")], {
    cwd: ROOT,
    env: {
      ...process.env,
      COCKPIT_DATA_DIR: dataDir,
      COCKPIT_LISTEN_HOST: "127.0.0.1",
      COCKPIT_LISTEN_PORT: String(port),
      COCKPIT_PORT: String(port),
      COCKPIT_STATIC_DIR: path.join(ROOT, "dist/web"),
      COCKPIT_LOG: "silent",
      ...extraEnv
    },
    stdio: "ignore"
  });
  const origin = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error("server exited early");
    try {
      const res = await fetch(`${origin}/api/health`);
      if (res.ok) break;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
    if (Date.now() > deadline) {
      child.kill("SIGKILL");
      throw new Error("server did not start");
    }
  }
  return {
    port,
    origin,
    dataDir,
    pid: child.pid ?? 0,
    stop: async () => {
      if (child.exitCode !== null) return;
      const done = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 4000);
      await done;
      clearTimeout(timer);
    }
  };
}

export interface SimSession {
  projectDir: string;
  sessionId: string;
  agentIds: string[];
}

export async function generateOnce(scenario: string, target: string, seed?: number, hookUrl?: string): Promise<SimSession[]> {
  const res = await runScenario({ scenario, target, once: true, seed, hookUrl: hookUrl ?? null });
  return res.sessions;
}

export interface StreamingRun {
  done: Promise<void>;
  stop: () => Promise<void>;
}

export function startStreaming(scenario: string, target: string, speed: number, hookUrl?: string): StreamingRun {
  const args = [path.join(ROOT, "simulator/run.mjs"), "--scenario", scenario, "--target", target, "--speed", String(speed)];
  if (hookUrl) args.push("--hook-url", hookUrl);
  const child = spawn(process.execPath, args, { cwd: ROOT, stdio: "ignore" });
  const done = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });
  return {
    done,
    stop: async () => {
      if (child.exitCode === null) child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
      await done;
      clearTimeout(timer);
    }
  };
}

export async function waitForFile(dir: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(dir) && listJsonl(dir).length > 0) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("no transcript files appeared");
}

export function listJsonl(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".jsonl")) out.push(p);
    }
  };
  walk(dir);
  return out;
}

export function rssKb(pid: number): number {
  try {
    return Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).trim()) || 0;
  } catch {
    return 0;
  }
}

export function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)] ?? 0;
}

export function writeResult(name: string, data: unknown): void {
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, name), JSON.stringify(data, null, 2));
}

export function mergeResult(name: string, key: string, data: unknown): void {
  fs.mkdirSync(RESULTS, { recursive: true });
  const file = path.join(RESULTS, name);
  let current: Record<string, unknown> = {};
  try {
    current = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    current = {};
  }
  current[key] = data;
  fs.writeFileSync(file, JSON.stringify(current, null, 2));
}

export function trackPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  return errors;
}

export const TILE = '[data-testid="agent-tile"]';
export const STRIP = '[data-testid="agent-strip"]';
export const MASTER = '[data-testid="master-tile"]';

export function shot(name: string): string {
  fs.mkdirSync(SHOTS, { recursive: true });
  return path.join(SHOTS, name);
}

export function tmpBase(): string {
  return os.tmpdir();
}
